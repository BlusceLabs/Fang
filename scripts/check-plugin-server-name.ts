#!/usr/bin/env bun
/**
 * Self-checks for plugin-scoped MCP server names (this checkout has no test
 * framework; scripts/check-*.ts fill that role).
 *
 * Run: bun scripts/check-plugin-server-name.ts
 */
import {
  DEFAULT_PLUGIN_NAMESPACE,
  normalizePluginNamespace,
  parsePluginServerName,
} from '../src/utils/plugins/serverName.js'

let failures = 0
function check(name: string, condition: boolean): void {
  if (condition) {
    console.log(`  ok   ${name}`)
  } else {
    failures++
    console.error(`  FAIL ${name}`)
  }
}

check('empty key is null', parsePluginServerName('') === null)
check('undefined key is null', parsePluginServerName(undefined) === null)
check('bare name is null', parsePluginServerName('slack') === null)
check('other prefix is null', parsePluginServerName('agent:foo:bar') === null)
check('prefix is case-sensitive', parsePluginServerName('Plugin:foo:bar') === null)

const basic = parsePluginServerName('plugin:foo:bar')
check('parses plugin and server', basic?.pluginName === 'foo' && basic?.serverName === 'bar')

const nested = parsePluginServerName('plugin:foo:bar:baz')
check(
  'server keeps further colons',
  nested?.pluginName === 'foo' && nested?.serverName === 'bar:baz',
)

const emptyNamespace = parsePluginServerName('plugin::bar')
check(
  'empty namespace falls back to the default',
  emptyNamespace?.pluginName === DEFAULT_PLUGIN_NAMESPACE,
)

const noServer = parsePluginServerName('plugin:foo')
check(
  'missing server segment is empty',
  noServer?.pluginName === 'foo' && noServer?.serverName === '',
)

check('normalize keeps a name', normalizePluginNamespace('work') === 'work')
check('normalize fills an empty segment', normalizePluginNamespace('') === DEFAULT_PLUGIN_NAMESPACE)
check('normalize fills undefined', normalizePluginNamespace(undefined) === DEFAULT_PLUGIN_NAMESPACE)

if (failures > 0) {
  console.error(`\n${failures} check(s) failed`)
  process.exit(1)
}
console.log('\nall checks passed')
