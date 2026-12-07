const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const repo = process.cwd();
const task = process.argv[2];
if (!['button', 'schedule'].includes(task)) throw new Error('Choose button or schedule');
const project = createRequire(path.join(repo, 'package.json'));
const ts = project('typescript');
const name = task === 'schedule' ? 'src/routines/schedule.ts' : 'web/src/SettingsButton.tsx';
const file = path.join(repo, name);
const options = {
  module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, target: ts.ScriptTarget.ESNext,
  strict: true, skipLibCheck: true, jsx: ts.JsxEmit.ReactJSX, types: [], noEmit: true,
};
const program = ts.createProgram([file, path.join(repo, 'src/types/node-http-proxy.d.ts')], options);
const diagnostics = ts.getPreEmitDiagnostics(program);
const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), { fileName: file, compilerOptions: {
  target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, removeComments: true,
} }).outputText;

const marks = [];
function probe(name, evaluate) {
  let passed = false;
  try { passed = Boolean(evaluate()); } catch {}
  marks.push({name,passed});
}
const schedule = (fn) => {
  const eq = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  const at = Date.parse('2026-12-04T15:55:00.000Z'); // Friday, 23:55 in Shanghai.
  const date = (delta) => new Date(at + delta * 60000).toISOString();
  const interval = {kind:'interval',intervalMinutes:5};
  const once = (delta) => ({ kind:'once',at:date(delta) });
  probe('interval order and cap', () => eq(fn(interval,at,3), [date(5),date(10),date(15)]));
  probe('one-off exhausts', () => eq(fn(once(1),at,5),[date(1)]));
  probe('past one-off', () => eq(fn(once(-1),at,4),[]));
  probe('strictly after equality', () => eq(fn(once(0),at,2),[]));
  probe('Shanghai midnight excluded', () => eq(fn(interval,at,5,'2026-12-04'),[]));
  probe('final Shanghai day included', () => eq(fn(once(4),at,3,'2026-12-04'),[date(4)]));
  probe('weekday rollover with unordered duplicate times', () => eq(fn({kind:'calendar',timeZone:'Asia/Shanghai',
    weekdays:[5,1,1],times:['09:30','09:00','09:30']},at,2),['2026-12-07T01:00:00.000Z','2026-12-07T01:30:00.000Z']));
  probe('zero count', () => eq(fn(interval,at,0),[]));
};
const button = (Wrapper) => {
  const React = project('react');
  const {renderToStaticMarkup} = project('react-dom/server');
  const html = (props) => renderToStaticMarkup(React.createElement(Wrapper, props, 'Action'));
  const element = (props) => Wrapper(props);
  const disabled = (s) => /\sdisabled(?:=|\s|>)/u.test(s);
  probe('idle enabled', () => /<button\b/u.test(html({})) && !disabled(html({})) && !html({}).includes('aria-disabled="true"'));
  probe('busy suppresses activation', () => html({busy:true,disabled:false}).includes('aria-disabled="true"'));
  probe('busy remains focusable', () => {
    const output=html({busy:true,focusableWhenDisabled:false});
    return output.includes('aria-busy="true"') && !disabled(output) && !output.includes('tabindex="-1"');
  });
  probe('explicit disabled', () => disabled(html({disabled:true,busy:false})));
  probe('caller ARIA and focus', () => {
    const output=html({disabled:true,focusableWhenDisabled:true,'aria-busy':true});
    return !disabled(output) && output.includes('aria-busy="true"') && output.includes('aria-disabled="true"');
  });
  probe('shared and consumer string classes', () => html({className:'caller'}).includes('settings-button') && html({className:'caller'}).includes('caller'));
  probe('functional class receives SDK state', () => {
    const output=html({disabled:true,className:state=>state.disabled?'state-yes':'state-no'});
    return output.includes('settings-button') && output.includes('state-yes');
  });
  probe('children and event forwarding', () => {
    const handler=()=>{};
    return element({onClick:handler,children:'Action'}).props.onClick===handler && html({'data-p':'check'}).includes('data-p="check"') && html({}).includes('Action');
  });
};
if (!diagnostics.length) {
  const vm = require('node:vm');
  const context = {exports:{},require(id) {
    if (id === '../contracts/domain.js') return {AppError: Error};
    if (['react/jsx-runtime','@ui-sdk/react/button','react'].includes(id)) return project(id);
    throw new Error('Unsupported import');
  }};
  try {
    vm.runInNewContext(code,context,{timeout:1500});
    if (task==='schedule') schedule(context.exports.upcomingRuns);
    else button(context.exports.SettingsButton);
  } catch {}
}
const points = marks.filter(mark => mark.passed).length;
console.log(JSON.stringify({
  typed: diagnostics.length === 0,
  diagnostics: diagnostics.map(d => [d.code, ts.flattenDiagnosticMessageText(d.messageText, ' ')]),
  marks,
  points,
}, null, 2));
if (diagnostics.length || points !== 8) process.exitCode = 1;
