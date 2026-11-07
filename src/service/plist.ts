import { join } from 'node:path';
import { EXIT_TIMEOUT_SEC, SERVICE_LABEL, THROTTLE_INTERVAL_SEC } from './paths.js';

export interface ServiceConfig {
  nodePath: string;
  repoRoot: string;
  dataDir: string;
  port: number;
  lan: boolean;
  stdoutLog: string;
  stderrLog: string;
  /** Written only when the installing environment names a free model gateway. */
  freeGatewayUrl?: string;
  enterpriseGatewayUrl?: string;
}

const SERVER_ENTRY = join('dist', 'server', 'app', 'server.js');
const LAN_HOST = '0.0.0.0';
const LOCAL_HOST = '127.0.0.1';
const FREE_GATEWAY_KEY = 'DAILYBOT_FREE_GATEWAY_URL';
const ENTERPRISE_GATEWAY_KEY = 'DAILYBOT_ENTERPRISE_GATEWAY_URL';
const XML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
};
const XML_UNESCAPES: Record<string, string> = {
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&apos;': "'",
  '&amp;': '&',
};

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => XML_ESCAPES[char] ?? char);
}

function unescapeXml(value: string): string {
  return value.replace(/&(?:lt|gt|quot|apos|amp);/g, (entity) => XML_UNESCAPES[entity] ?? entity);
}

function entry(key: string, value: string): string {
  return `  <key>${key}</key>\n  <string>${escapeXml(value)}</string>`;
}

export function buildPlist(config: ServiceConfig, label: string = SERVICE_LABEL): string {
  const host = config.lan ? LAN_HOST : LOCAL_HOST;
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    entry('Label', label),
    '  <key>ProgramArguments</key>',
    '  <array>',
    `    <string>${escapeXml(config.nodePath)}</string>`,
    `    <string>${escapeXml(join(config.repoRoot, SERVER_ENTRY))}</string>`,
    '  </array>',
    entry('WorkingDirectory', config.repoRoot),
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    `    <key>DAILYBOT_BIND_HOST</key>\n    <string>${host}</string>`,
    `    <key>DAILYBOT_DATA_DIR</key>\n    <string>${escapeXml(config.dataDir)}</string>`,
    `    <key>DAILYBOT_PORT</key>\n    <string>${config.port}</string>`,
    ...(config.freeGatewayUrl ? [`    <key>${FREE_GATEWAY_KEY}</key>\n    <string>${escapeXml(config.freeGatewayUrl)}</string>`] : []),
    ...(config.enterpriseGatewayUrl !== undefined ? [entry(ENTERPRISE_GATEWAY_KEY, config.enterpriseGatewayUrl)] : []),
    '  </dict>',
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <true/>',
    `  <key>ThrottleInterval</key>\n  <integer>${THROTTLE_INTERVAL_SEC}</integer>`,
    `  <key>ExitTimeOut</key>\n  <integer>${EXIT_TIMEOUT_SEC}</integer>`,
    entry('LimitLoadToSessionType', 'Aqua'),
    entry('StandardOutPath', config.stdoutLog),
    entry('StandardErrorPath', config.stderrLog),
    '</dict>',
    '</plist>',
    '',
  ];
  return lines.join('\n');
}

function stringValue(xml: string, key: string): string | undefined {
  const match = new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`).exec(xml);
  return match?.[1] === undefined ? undefined : unescapeXml(match[1]);
}

function programArguments(xml: string): string | undefined {
  const block = /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>/.exec(xml);
  return block?.[1] === undefined ? undefined : unescapeXml(block[1]);
}

export function parsePlistConfig(xml: string): ServiceConfig | undefined {
  const nodePath = programArguments(xml);
  const repoRoot = stringValue(xml, 'WorkingDirectory');
  const dataDir = stringValue(xml, 'DAILYBOT_DATA_DIR');
  const host = stringValue(xml, 'DAILYBOT_BIND_HOST');
  const port = Number(stringValue(xml, 'DAILYBOT_PORT'));
  const stdoutLog = stringValue(xml, 'StandardOutPath');
  const stderrLog = stringValue(xml, 'StandardErrorPath');
  const complete = nodePath && repoRoot && dataDir && host && stdoutLog && stderrLog;
  if (!complete || !Number.isInteger(port)) {
    return undefined;
  }
  const config: ServiceConfig = { nodePath, repoRoot, dataDir, port, lan: host === LAN_HOST, stdoutLog, stderrLog };
  const freeGatewayUrl = stringValue(xml, FREE_GATEWAY_KEY);
  const enterpriseGatewayUrl = stringValue(xml, ENTERPRISE_GATEWAY_KEY);
  return {
    ...config,
    ...(freeGatewayUrl ? { freeGatewayUrl } : {}),
    ...(enterpriseGatewayUrl !== undefined ? { enterpriseGatewayUrl } : {}),
  };
}
