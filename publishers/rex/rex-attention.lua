-- Publishes what needs you in Rex to deck-attention, as the source com.superlogical.rex.
--
--   rex do rex-attention.lua --all
--
-- publishers/rex/install.sh runs it in the background with a LaunchAgent. It reads every session's panes
-- and their Program Status Protocol records, and writes one item per pane that waits on you:
--   blocked (a permission, a question, a sign-in)  needs-you
--   error                                          failed
--   done, until the pane has been focused since    done
-- Items carry the pane's block ID as their ref, so a handler such as Rex Deck can open the pane.

local TERMINAL = "com.superlogical.terminal"
local SOURCE = "com.superlogical.rex"
local RESCAN_SECONDS = 15
local DEBOUNCE_SECONDS = 0.3
local HEARTBEAT_SECONDS = 60

local dir = os.getenv("DECK_ATTENTION_DIR") or (os.getenv("HOME") .. "/Library/Application Support/deck-attention/sources")
local path = dir .. "/" .. SOURCE .. ".json"
rex.exec{ "mkdir", "-p", dir }

local RANK = { blocked = 5, error = 4, working = 3, done = 2, idle = 1, unknown = 0 }
local BLOCKED_DETAIL = { permission = "Needs approval", question = "Has a question", auth = "Needs sign-in" }

-- Finished panes you've looked at: block ID → the updated_at of the done record seen. Kept across restarts;
-- the very first run counts every pane already finished as seen, so only new work shows up.
local state_dir = (os.getenv("XDG_STATE_HOME") or (os.getenv("HOME") .. "/.local/state")) .. "/deck-attention"
local seen_path = state_dir .. "/rex-seen.json"
rex.exec{ "mkdir", "-p", state_dir }
local seen = {}
local first_run = true
do
  local handle = io.open(seen_path, "r")
  if handle then
    local ok, decoded = pcall(rex.json.decode, handle:read("*a"))
    handle:close()
    if ok and type(decoded) == "table" then seen, first_run = decoded, false end
  end
end
local seen_changed = false

local function save_seen()
  local temporary = seen_path .. ".tmp"
  local handle = assert(io.open(temporary, "w"))
  handle:write(rex.json.encode(seen))
  handle:close()
  assert(os.rename(temporary, seen_path))
end

-- Rex's own names for a pane or tab nobody named.
local function named(label)
  if not label or label:lower() == "shell" or label:lower() == "terminal" or label:match("^Window %x%x%x%x%x%x%x%x$") then return nil end
  return label
end

-- A connection can only read a session it is attached to, and stays attached once it is.
local attached = {}

local function session_view(session_id)
  if not attached[session_id] then
    local result = rex.call("session.attach", { session_id = session_id })
    if result then
      attached[session_id] = true
      return result.view
    end
  end
  local view = rex.session.view{ session_id = session_id }
  attached[session_id] = view and true or nil
  return view
end

-- The most urgent of a pane's status records, as Rex Deck reads them.
local function status_of(records)
  local chosen, chosen_state = nil, "unknown"
  for _, record in ipairs(records or {}) do
    local state = RANK[record.state] and record.state or "idle"
    if not chosen or RANK[state] > RANK[chosen_state] then
      chosen, chosen_state = record, state
    end
  end
  return chosen_state, chosen or {}
end

-- Agents prefix titles with spinners and glyphs ("π ⠇ ", "✳ "); keep from the first letter or digit on.
local function clean(text)
  if not text or text == "" then return nil end
  local start = text:find("[%w]")
  local cleaned = start and text:sub(start) or text
  cleaned = cleaned:gsub("%s+$", "")
  return cleaned ~= "" and cleaned or nil
end

local function basename(pwd)
  return pwd and pwd:gsub("/+$", ""):match("([^/]+)$") or nil
end

local function scan()
  local list = rex.call("session.list")
  if not list then return nil end
  local sessions = list.sessions or {}
  local items = {}
  for _, session in ipairs(sessions) do
    local view = session_view(session.session_id)
    for _, window in ipairs(view and view.windows or {}) do
      local blocks = {}
      for _, layer in ipairs(window.layers or {}) do
        for _, block in ipairs(layer.blocks or {}) do
          if block.creator_name == TERMINAL then table.insert(blocks, block) end
        end
      end
      for _, block in ipairs(blocks) do
        local target = { session_id = session.session_id, block_id = block.block_id }
        local status = rex.block.call(TERMINAL, "program_status", target)
        local state, record = status_of(status and status.records)
        local focused = view.active_window_id == window.window_id and window.focused_block_id == block.block_id
        local finished = record.updated_at or ""
        if state == "done" and (focused or first_run) and seen[block.block_id] ~= finished then
          seen[block.block_id] = finished
          seen_changed = true
        end
        local level = state == "blocked" and "needs-you" or state == "error" and "failed"
          or (state == "done" and seen[block.block_id] ~= finished and "done") or nil
        if level then
          local title = rex.block.call(TERMINAL, "title", target)
          local pwd = rex.block.call(TERMINAL, "pwd", target)
          -- A tab holding one terminal is named by its tab; split panes by their own label or title.
          local name = clean(named(block.label)) or (#blocks == 1 and clean(named(window.label))) or clean(title and title.title)
            or clean(named(window.label)) or basename(pwd and pwd.pwd) or "Terminal"
          if #sessions > 1 and clean(view.label) and clean(view.label) ~= name then name = clean(view.label) .. " · " .. name end
          local detail = record.msg
          if not detail or detail == "" then
            detail = level == "needs-you" and (BLOCKED_DETAIL[record.kind] or "Needs you") or level == "failed" and "Failed" or "Finished"
          end
          table.insert(items, {
            id = block.block_id,
            level = level,
            title = name,
            detail = detail,
            since = record.updated_at,
            ref = block.block_id,
          })
        end
      end
    end
  end
  first_run = false
  if seen_changed then
    seen_changed = false
    save_seen()
  end
  return items
end

local last_items = nil
local last_write = 0

local function publish(force)
  local items = scan()
  if not items then return end
  local encoded = rex.json.encode(items)
  if not force and encoded == last_items then return end
  last_items = encoded
  last_write = os.time()
  local file = {
    version = 1,
    source = SOURCE,
    name = "Rex",
    updated = os.date("!%Y-%m-%dT%H:%M:%SZ"),
    expires = os.date("!%Y-%m-%dT%H:%M:%SZ", os.time() + HEARTBEAT_SECONDS * 2 + RESCAN_SECONDS),
    items = items,
  }
  local temporary = path .. ".tmp"
  local handle = assert(io.open(temporary, "w"))
  handle:write(rex.json.encode(file), "\n")
  handle:close()
  assert(os.rename(temporary, path))
end

local pending
local function soon()
  if pending then pending:cancel() end
  pending = rex.after(DEBOUNCE_SECONDS, function()
    pending = nil
    publish(false)
  end)
end

rex.on("block_event", function(ctx, ev)
  if ev.name == "program_status_changed" or ev.name == "program_status_removed" then soon() end
end)
for _, name in ipairs({ "session_view_changed", "active_window_changed", "block_closed", "session_created", "session_destroyed" }) do
  rex.on(name, function() soon() end)
end

publish(true)
rex.every(RESCAN_SECONDS, function()
  publish(os.time() - last_write >= HEARTBEAT_SECONDS)
end)
