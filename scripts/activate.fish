# Activate this checkout for the current fish shell:
#
#   source ./scripts/activate.fish
#
# `fang` becomes a function for this checkout: it runs only while the shell is
# inside this worktree and refuses outside it. The prompt is prefixed with the
# worktree name and `deactivate` undoes exactly what activation changed.
#
# There is no environment to sync here: Bun resolves node_modules itself.
# Run `bun run setup` first if dependencies are missing.

set -l repo (path resolve (path dirname (status filename))/..)

if not command -q bun
    echo 'activate.fish: bun is not on PATH; install Bun first (https://bun.sh)' >&2
    return 1
end

# Re-activating deactivates first, as activate.sh and activate.ps1 do.
functions -q deactivate
and deactivate

set -g __fang_worktree $repo
# The branch names the worktree. A checkout cannot share a branch with another.
set -g __fang_worktree_name (git -C $repo rev-parse --abbrev-ref HEAD 2>/dev/null)
if test -z "$__fang_worktree_name" -o "$__fang_worktree_name" = HEAD
    set __fang_worktree_name (path basename $repo)
end

function __fang_worktree_here
    set -l top (git rev-parse --show-toplevel 2>/dev/null)
    or return 1
    test (path resolve $top) = (path resolve $__fang_worktree)
end

function fang --description 'fang of the activated checkout'
    if not __fang_worktree_here
        echo "fang: $PWD is outside $__fang_worktree; refusing (the installed command is hidden while this checkout is active)" >&2
        return 1
    end
    pushd $__fang_worktree >/dev/null
    bun run src/entrypoints/cli.tsx $argv
    set -l code $status
    popd >/dev/null
    return $code
end

# --- prompt: prefix the worktree name while inside it ----------------------
if functions -q fish_prompt
    functions -c fish_prompt __fang_saved_fish_prompt
end

function fish_prompt
    if __fang_worktree_here
        printf '(%s) ' $__fang_worktree_name
    end
    if functions -q __fang_saved_fish_prompt
        __fang_saved_fish_prompt
    else
        printf '%s> ' (prompt_pwd)
    end
end

function deactivate --description 'undo activate.fish'
    functions -e fish_prompt
    if functions -q __fang_saved_fish_prompt
        functions -c __fang_saved_fish_prompt fish_prompt
        functions -e __fang_saved_fish_prompt
    end
    set -eg __fang_worktree __fang_worktree_name
    functions -e deactivate fang __fang_worktree_here
end
