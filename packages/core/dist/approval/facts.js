/**
 * Human-readable Approval Fact Summarizer
 * Classifies sensitive tool calls (shell commands, file writes, deletes, package installs)
 * into a concise one-line `fact` + `factHighlight` + raw `command`.
 */

const WRAPPERS = new Set(['sudo', 'env', 'nohup', 'nice', 'command', 'exec', 'xargs', 'time', 'timeout'])
const DELETE_PROGS = new Set(['rm', 'rmdir', 'unlink', 'shred', 'del', 'remove-item'])
const INSTALL_PROGS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'pip', 'pip3', 'cargo', 'apt', 'apt-get'])
const COMMAND_TOOLS = new Set(['bash', 'terminal', 'terminal_send', 'pwsh', 'powershell'])

export function extractCommandText(toolName, args) {
  if (!COMMAND_TOOLS.has(toolName) || !args || typeof args !== 'object') return undefined
  const raw =
    typeof args.command === 'string' && args.command
      ? args.command
      : typeof args.cmd === 'string' && args.cmd
        ? args.cmd
        : ''
  return raw || undefined
}

function stripWrappers(tokens) {
  let out = tokens
  for (let i = 0; i < 6 && out.length > 0; i++) {
    const base = out[0].replace(/^.*[/\\]/, '').toLowerCase()
    if (!WRAPPERS.has(base)) break
    out = out.slice(1)
    while (out.length > 0 && (out[0].startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(out[0]))) {
      out = out.slice(1)
    }
    if ((base === 'timeout' || base === 'nice') && out.length > 1 && /^[\d.]+[smhd]?$/.test(out[0])) {
      out = out.slice(1)
    }
  }
  return out
}

export function deriveApprovalFacts(toolName = '', args = {}) {
  if (!args || typeof args !== 'object') {
    return { fact: undefined, highlight: false, command: undefined }
  }

  const command = extractCommandText(toolName, args)
  if (command) {
    const firstSeg = command.split(/\n|&&|\|\||;|\|/)[0]?.trim() || command
    const tokens = stripWrappers(firstSeg.split(/\s+/).filter(Boolean))
    const prog = (tokens[0] || '').replace(/^.*[/\\]/, '').toLowerCase()
    const sub = (tokens[1] || '').toLowerCase()

    if (DELETE_PROGS.has(prog)) {
      const targets = tokens.slice(1).filter((t) => !t.startsWith('-')).slice(0, 3)
      const label = targets.length > 0 ? targets.join('、') : '文件/目录'
      return {
        fact: `删除 ${label}`.slice(0, 60),
        highlight: true,
        command,
      }
    }
    if (prog === 'git' && (sub === 'push' || sub === 'reset' || sub === 'clean')) {
      return {
        fact: `执行 git ${sub}`.slice(0, 60),
        highlight: true,
        command,
      }
    }
    if (INSTALL_PROGS.has(prog) && (sub === 'install' || sub === 'i' || sub === 'add')) {
      const pkgs = tokens.slice(2).filter((t) => !t.startsWith('-')).slice(0, 3)
      return {
        fact: `安装依赖 ${pkgs.length ? pkgs.join(', ') : prog}`.slice(0, 60),
        highlight: true,
        command,
      }
    }
    return {
      fact: `执行命令 ${prog || toolName}`.slice(0, 60),
      highlight: false,
      command,
    }
  }

  const filePath = args.file_path || args.path || ''
  if (typeof filePath === 'string' && filePath) {
    const shortName = filePath.replace(/\\/g, '/').split('/').filter(Boolean).slice(-2).join('/')
    const isDelete = /delete|remove|unlink/i.test(toolName)
    return {
      fact: `${isDelete ? '删除' : '修改文件'} ${shortName}`.slice(0, 60),
      highlight: isDelete,
      command: undefined,
    }
  }

  return { fact: undefined, highlight: false, command: undefined }
}
