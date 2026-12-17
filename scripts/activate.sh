#!/usr/bin/env bash
# ============================================================================
# Activate this checkout for the current shell:
#
#   source ./scripts/activate.sh
#
# `fang` becomes a shell function for this checkout: it runs only while the
# shell is inside this worktree and refuses outside it, so a sibling worktree
# keeps its own command. The prompt is prefixed with the worktree name and
# `deactivate` undoes exactly what activation changed.
#
# There is no environment to sync here: Bun resolves node_modules itself.
# Run `bun run setup` first if dependencies are missing.
#
# The prompt hook is bash's PROMPT_COMMAND; zsh ignores it (PS1 itself is
# restored on deactivate either way).
# ============================================================================

_fang_repo="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)"

if ! command -v bun >/dev/null 2>&1; then
    printf '%s\n' 'activate: bun is not on PATH; install Bun first (https://bun.sh)' >&2
    unset _fang_repo
    return 1 2>/dev/null || exit 1
fi

# Re-activating deactivates first. Keyed on the function: child shells never
# inherit functions, so there is nothing to undo there.
if [ "$(type -t deactivate 2>/dev/null)" = "function" ]; then
    deactivate
fi

__FANG_WORKTREE="$_fang_repo"
# The branch names the worktree. A checkout cannot share a branch with another.
__FANG_WORKTREE_NAME="$(git -C "$_fang_repo" rev-parse --abbrev-ref HEAD 2>/dev/null || :)"
if [ -z "$__FANG_WORKTREE_NAME" ] || [ "$__FANG_WORKTREE_NAME" = HEAD ]; then
    __FANG_WORKTREE_NAME="$(basename "$_fang_repo")"
fi

_fang_worktree_here() {
    _fang_top="$(git rev-parse --show-toplevel 2>/dev/null)" || return 1
    [ "$(cd "$_fang_top" && pwd -P)" = "$(cd "$__FANG_WORKTREE" && pwd -P)" ]
}

fang() {
    _fang_worktree_here || {
        printf '%s\n' "fang: $(pwd) is outside $__FANG_WORKTREE; refusing (the installed command is hidden while this checkout is active)" >&2
        return 1
    }
    (
        cd "$__FANG_WORKTREE" || exit 1
        exec bun run src/entrypoints/cli.tsx "$@"
    )
}

# --- prompt: prefix the worktree name while inside it ----------------------
__FANG_SAVED_PS1="${PS1-__FANG_UNSET__}"
__FANG_SAVED_PROMPT_COMMAND="${PROMPT_COMMAND-__FANG_UNSET__}"

_fang_prompt() {
    if [ "$__FANG_SAVED_PS1" = "__FANG_UNSET__" ]; then
        _fang_base_ps1=""
    else
        _fang_base_ps1="$__FANG_SAVED_PS1"
    fi
    if _fang_worktree_here; then
        PS1="($__FANG_WORKTREE_NAME) $_fang_base_ps1"
    else
        PS1="$_fang_base_ps1"
    fi
}

if [ -n "${PROMPT_COMMAND-}" ]; then
    PROMPT_COMMAND="_fang_prompt; ${PROMPT_COMMAND}"
else
    PROMPT_COMMAND=_fang_prompt
fi
_fang_prompt

deactivate() {
    if [ "$__FANG_SAVED_PS1" = "__FANG_UNSET__" ]; then
        unset PS1
    else
        PS1="$__FANG_SAVED_PS1"
    fi
    if [ "$__FANG_SAVED_PROMPT_COMMAND" = "__FANG_UNSET__" ]; then
        unset PROMPT_COMMAND
    else
        PROMPT_COMMAND="$__FANG_SAVED_PROMPT_COMMAND"
    fi
    unset __FANG_WORKTREE __FANG_WORKTREE_NAME \
          __FANG_SAVED_PS1 __FANG_SAVED_PROMPT_COMMAND
    unset -f deactivate fang _fang_worktree_here _fang_prompt
    unset _fang_repo _fang_top _fang_base_ps1
}

unset _fang_repo
