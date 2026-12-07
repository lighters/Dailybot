import { relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

const root = process.cwd();
const pi = '@earendil-works/pi-durable';
const product = /^(?:src|web\/src|desktop\/electron\/src)\//u;
const probe = 'tests/fixtures/pi-driver-boundary.ts';
const driverMethods = ['Harness.open', 'createSession', 'Conversation.submit', 'ConversationHandle.submit'] as const;
const projectPath = (file: string) => relative(root, file).split(sep).join('/');

function inspectProductDrivers() {
  const config = ts.readConfigFile(resolve(root, 'tsconfig.json'), ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  const files = parsed.fileNames.filter(path => product.test(projectPath(path)));
  if (!files.length || parsed.errors.length) throw new Error('Cannot resolve product source files from tsconfig.json');
  files.push(resolve(root, probe));
  const program = ts.createProgram(files, parsed.options);
  const checker = program.getTypeChecker();

  const resolved = ts.resolveModuleName(pi, resolve(root, 'src/runtime/pi-adapter.ts'), parsed.options, ts.sys).resolvedModule;
  const entry = resolved && program.getSourceFile(resolved.resolvedFileName);
  const module = entry && checker.getSymbolAtLocation(entry);
  if (!entry || !module) throw new Error(`Cannot resolve installed driver ${pi}`);
  const exports = checker.getExportsOfModule(module);
  const declarations = new Map<ts.Node, string>();

  for (const name of driverMethods) {
    const [owner, method] = name.split('.');
    const member = exports.find(symbol => symbol.name === owner);
    if (!member) throw new Error(`Missing driver export ${owner}`);
    const symbol = member.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(member) : member;
    const ownerType = symbol.flags & ts.SymbolFlags.Interface
      ? checker.getDeclaredTypeOfSymbol(symbol) : checker.getTypeOfSymbolAtLocation(symbol, entry);
    const target = method ? ownerType.getProperty(method) : symbol;
    const signatures = target && checker.getTypeOfSymbolAtLocation(target, entry).getCallSignatures();
    if (!signatures?.length) throw new Error(`Missing driver signature ${name}`);
    for (const signature of signatures) {
      if (!signature.declaration) throw new Error(`Missing driver declaration ${name}`);
      declarations.set(signature.declaration, name);
    }
  }

  const violations: string[] = [];
  const controls: string[] = [];
  for (const file of files) {
    const path = projectPath(file);
    if (path.startsWith('src/runtime/')) continue;
    const source = program.getSourceFile(file);
    if (!source) throw new Error(`Cannot inspect ${path}`);
    function visit(node: ts.Node): void {
      if (ts.isCallExpression(node)) {
        const declaration = checker.getResolvedSignature(node)?.declaration;
        const name = declaration && declarations.get(declaration);
        if (name && path === probe) {
          controls.push(name);
        } else if (name && source) {
          const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
          violations.push(`${path}:${line} called ${name} outside src/runtime/`);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  return { violations, controls };
}

it('only the runtime opens a Pi harness or session, or submits a durable conversation turn', () => {
  const { violations, controls } = inspectProductDrivers();
  expect(controls).toEqual(['Harness.open', ...driverMethods]);
  expect(violations).toEqual([]);
}, 30_000);
