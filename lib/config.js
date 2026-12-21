'use strict';

/**
 * 插件配置：目前只有一个可选项 cliPath（留空 = 自动探测 lceda-pro / easyeda-pro）。
 * 配置由宿主 configSchema 表单写入 plugin:<id> 存储，经 ctx.config 读取。
 */

const DEFAULTS = {
  /** 留空 = 自动探测；可填绝对路径或 PATH 上的命令名 */
  cliPath: '',
};

async function getConfig(configApi) {
  const config = { ...DEFAULTS };
  if (!configApi) return config;
  try {
    if (typeof configApi.getData === 'function') {
      const all = await configApi.getData();
      if (all && typeof all === 'object' && typeof all.cliPath === 'string') {
        config.cliPath = all.cliPath.trim();
        return config;
      }
    }
  } catch {
    /* fall through to getValue */
  }
  if (typeof configApi.getValue === 'function') {
    try {
      const value = await configApi.getValue('cliPath', '');
      if (typeof value === 'string') config.cliPath = value.trim();
    } catch {
      /* ignore */
    }
  }
  return config;
}

module.exports = { DEFAULTS, getConfig };
