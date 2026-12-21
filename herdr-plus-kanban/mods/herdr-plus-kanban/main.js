import { View, div, svg, image } from "gpui-kit";
import { RADIUS, stroke, strokeColor } from "./_kit/ui-tokens.js";
import { v_flex, h_flex, Button, Checkbox, InputState, Input, TextareaState, Textarea, ScrollHandle, Scrollbar, Popup } from "gpui-base";
import {
  agents, checking, closeOverlay, home, nextCommand, openOverlay, hc, notify, panes, pickFolder, props, run, setShared, shared, spaces, terminals, theme,
} from "herdr";
import {
  STATUSES, STATUS_LABELS, SESSION_PROFILE_LABELS,
  archiveCard, assignCard, bindRun, cloneBoard, closeCardPane, createCard, editCard, emptyBoard, failRun, findCard,
  loadBoard, matchesBoardSearch, moveCard, observeTerminals, reserveRun, saveBoard, unarchiveCard, visibleBoardCards, boardSharedKey,
} from "./board.js";
import { chatReadState } from "./read-state.js";
import {
  getCachedAgents, getModelsForAgent, getQuickModels, hasCachedModels, loadAgents, loadModels, openAgent, recoverAgent, reopenCardSession, spaceLiveFolder, startCardSession,
} from "./launch.js";
import {
  agentFamily, detectTriggerAtCaret, discoverSkills, discoverWorkspaceFiles, effectiveDraftLocation,
  FILE_SEARCH_BATCH_SIZE, filterPickerItems, formatPickerSelection, replaceTextareaTrigger,
  searchWorkspaceFileCatalog, searchWorkspacePaths, skillSigilForAgent,
} from "./mentions.js";

function shortPath(p) {
  if (!p) return "";
  const h = home();
  if (p === h) return "~";
  if (p.startsWith(h + "/")) return "~" + p.slice(h.length);
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : p;
}

function fmtTime(iso) {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  } catch {
    return "";
  }
}

function reopenActivity(card, terminalIsLive) {
  if (!card.runId || !(card.sessionId || card.terminal)) return "";
  if (["closed", "exited"].includes(card.activity)) return card.activity;
  // Archived cards keep their last saved activity even after their terminal closes.
  return card.archived && card.sessionId && !terminalIsLive ? "closed" : "";
}

const terminalIsLiveFor = (card, termSet) => Boolean(card.terminal) && termSet.has(card.terminal);

export default class KanbanBoard extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.modalMode = p.modal || null; // null | "details" | "blocked"
    this.boardId = p.boardId || "personal";
    this.board = emptyBoard(this.boardId);
    const cachedBoard = shared(boardSharedKey(this.boardId));
    if (cachedBoard && cachedBoard.version === 1 && Array.isArray(cachedBoard.cards)) {
      this.board = cachedBoard;
    }
    this.lastSavedRevision = this.board.revision ?? -1;
    this.saving = false;
    this.loading = !checking();
    this.error = "";
    this.dialogError = "";
    this.searchQuery = "";
    this.showArchived = false;
    this.unreadOnly = false;
    this.onlyCurrentSpace = false;
    this.draggingCardId = null;
    this.dragOverStatus = null;
    this.statusMenuCardId = null;
    this.pendingCards = new Set();
    this.observing = false;

    this.modal = null;
    this.editingCardId = p.cardId || "";
    this.creatingStatus = p.defaultStatus === "ready" ? "ready" : "backlog";
    this.blockingCardId = this.modalMode === "blocked" ? (p.cardId || "") : "";
    this.draft = {
      title: "",
      description: "",
      spaceId: "",
      folder: "",
      machine: null,
      launchMode: "tab",
      worktreeBranch: "",
      agentKey: "",
      agentName: "",
      agentArgv: [],
      model: "auto",
      sessionProfile: "interactive-assisted",
    };
    this.modelFilterQuery = "";
    this.modelHighlightIndex = 0;
    this.syncingDraft = false;
    this.mentionTrigger = null;
    this.mentionDismissed = null;
    this.mentionHighlightKey = null;
    this.mentionHovered = false;
    this.mentionFileCache = { key: "", status: "idle", files: [], error: "", reqId: 0 };
    this.mentionSkillCache = { key: "", status: "idle", skills: [], excludedIds: new Set(), partial: false, error: "", reqId: 0 };

    this.handle = cx.focus_handle();
    this.choiceFocus = Object.fromEntries(["space", "folder", "launch", "agent", "model", "profile", "cancel", "save"]
      .map((group) => [group, cx.focus_handle()]));
    this.detailsScroll = ScrollHandle.new();
    this.modelScroll = ScrollHandle.new();
    this.mentionScrolls = { file: ScrollHandle.new(), skill: ScrollHandle.new() };
    this.searchInput = InputState.new({ placeholder: "Search tasks, agents, spaces, or blockers..." });
    this.searchInput.on("change", (_e, cx) => {
      this.searchQuery = this.searchInput.value();
      cx.notify();
    });

    this.detailsTitleInput = InputState.new({ placeholder: "Short, clear task title" });
    this.detailsTitleInput.on("change", (_e, cx) => {
      this.draft.title = this.detailsTitleInput.value();
      cx.notify();
    });

    this.detailsDescInput = TextareaState.new({ placeholder: "Describe the goal, constraints, or acceptance criteria...", rows: 4 });
    this.detailsDescInput.set_auto_grow(4, 12);
    this.detailsDescInput.on("change", (_e, cx) => {
      this.draft.description = this.detailsDescInput.value();
      if (!this.syncingDraft && (this.modalMode === "details" || this.modal === "details")) {
        this.detailsInputFocused = "description";
        this.refreshMentionTrigger(cx, { resetHighlight: true });
      }
      cx.notify();
    });

    this.detailsBranchInput = InputState.new({ placeholder: "Optional branch name (default: kanban/<id>-<slug>)" });
    this.detailsBranchInput.on("change", (_e, cx) => {
      this.draft.worktreeBranch = this.detailsBranchInput.value();
      cx.notify();
    });

    this.detailsModelFilterInput = InputState.new({ placeholder: "Filter or type custom model ID (e.g. github-copilot/gemini-4-argon)..." });
    this.detailsInputs = {
      title: this.detailsTitleInput, description: this.detailsDescInput,
      branch: this.detailsBranchInput, searchModel: this.detailsModelFilterInput,
    };
    for (const [field, input] of Object.entries(this.detailsInputs)) {
      input.on("focus", (_e, cx) => {
        this.detailsInputFocused = field;
        if (field !== "description") {
          this.mentionTrigger = null;
          this.mentionHighlightKey = null;
          this.mentionHovered = false;
        }
        cx.notify();
      });
      input.on("blur", (_e, cx) => {
        if (this.detailsInputFocused === field) this.detailsInputFocused = null;
        if (field === "description" && !this.mentionHovered) {
          this.mentionTrigger = null;
          this.mentionHighlightKey = null;
        }
        cx.notify();
      });
    }
    if (this.modalMode === "details") {
      // The textarea binds Tab to indentation in its own Input context.
      cx.bind_keys(["KanbanTaskDetails", "KanbanTaskDetails > Input", "KanbanModelSearch > Input"].flatMap((context) => [
        { keystroke: "tab", action: "kanban_details_next", context },
        { keystroke: "shift-tab", action: "kanban_details_prev", context },
      ]).concat([
        { keystroke: "up", action: "kanban_model_prev", context: "KanbanModelSearch > Input" },
        { keystroke: "down", action: "kanban_model_next", context: "KanbanModelSearch > Input" },
      ]).concat(
        ["KanbanMentionOpen", "KanbanMentionSelected", "KanbanMentionColumns"].flatMap((name) =>
          [name, `${name} > Input`].flatMap((context) => [
            { keystroke: "tab", action: "kanban_details_next", context },
            { keystroke: "shift-tab", action: "kanban_details_prev", context },
            { keystroke: "up", action: "kanban_mention_prev", context },
            { keystroke: "down", action: "kanban_mention_next", context },
            { keystroke: "escape", action: "kanban_mention_dismiss", context },
            ...(name !== "KanbanMentionOpen" ? [{ keystroke: "enter", action: "kanban_mention_confirm", context }] : []),
            ...(name === "KanbanMentionColumns" ? [
              { keystroke: "left", action: "kanban_mention_left", context },
              { keystroke: "right", action: "kanban_mention_right", context },
            ] : []),
          ]),
        ),
      ));
    }
    this.detailsModelFilterInput.on("change", (_e, cx) => {
      this.modelFilterQuery = this.detailsModelFilterInput.value();
      this.modelHighlightIndex = 0;
      cx.notify();
    });
    this.detailsModelFilterInput.on("submit", (_e, cx) => {
      const q = this.modelFilterQuery.trim();
      if (!q) return;
      const models = getModelsForAgent(this.draft.agentKey, this.draft.machine);
      const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
      const matches = models.filter((m) => {
        const hay = `${m.id} ${m.label}`.toLowerCase();
        return tokens.every((tok) => hay.includes(tok));
      });
      const picked = matches[this.modelHighlightIndex] ?? matches[0] ?? null;
      this.draft.model = picked ? picked.id : q;
      this.modelFilterQuery = "";
      this.modelHighlightIndex = 0;
      this.detailsModelFilterInput.set_value("");
      cx.notify();
    });

    this.blockedReasonInput = TextareaState.new({ placeholder: "Why is this task blocked?", rows: 3 });

    this.handle.focus();

    if (checking()) {
      this.showArchived = true;
      this.board.cards = [
        {
          id: "check-card-1",
          title: "Sample unstarted task",
          description: "Verify unstarted card rendering",
          agentKey: "copilot",
          agentName: "GitHub Copilot",
          agentArgv: ["copilot"],
          spaceId: "",
          folder: "~/project",
          machine: null,
          launchMode: "worktree",
          worktreeBranch: "kanban/check",
          sessionProfile: "interactive-assisted",
          status: "backlog",
          blockReason: "",
          blockSource: "",
          runId: "",
          terminal: "",
          paneId: "",
          tabId: "",
          activity: "",
          liveTitle: "",
          archived: false,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          lastObservedAt: "",
          monitorError: "",
          history: [{ at: new Date().toISOString(), message: "Card created." }],
        },
        {
          id: "check-card-2",
          title: "Sample running task",
          description: "Verify running card & menu rendering",
          agentKey: "opencode",
          agentName: "OpenCode",
          agentArgv: ["opencode"],
          spaceId: "",
          folder: "~/project",
          machine: null,
          launchMode: "tab",
          worktreeBranch: "",
          sessionProfile: "autopilot-allow-all",
          status: "blocked",
          blockReason: "Waiting on user input",
          blockSource: "session",
          runId: "run-1",
          terminal: "t99",
          paneId: "p99",
          tabId: "tb99",
          activity: "working",
          liveTitle: "Working on task",
          archived: false,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          lastObservedAt: new Date().toISOString(),
          monitorError: "",
          history: [{ at: new Date().toISOString(), message: "Started." }],
        },
      ];
      this.board.cards.push({
        ...this.board.cards[0],
        id: "check-card-3",
        title: "Sample archived task",
        description: "Verify archived card visibility and search.",
        status: "done",
        archived: true,
        history: [{ at: new Date().toISOString(), message: "Card archived." }],
      });
      this.statusMenuCardId = "check-card-1";
      this.editingCardId = "check-card-1";
      return;
    }

    if (!this.modalMode && p.overlay) {
      setShared("herdr-plus.kanban.overlay.open", true);
    }
    if (this.modalMode === "details") {
      this.syncDraftFromCard(this.board.cards.find((c) => c.id === this.editingCardId) ?? null, cx);
    } else if (this.modalMode === "blocked") {
      const card = this.board.cards.find((c) => c.id === this.blockingCardId) ?? null;
      this.blockedReasonInput.set_value(card?.blockReason || "");
      cx.timer.after(60, () => this.blockedReasonInput.focus());
    } else {
      cx.timer.after(80, () => this.handle.focus());
    }

    cx.spawn(async (cx) => {
      try {
        const loaded = await loadBoard(this.boardId);
        this.board = loaded;
        this.lastSavedRevision = loaded.revision;
        if (this.modalMode === "details") {
          const card = loaded.cards.find((c) => c.id === this.editingCardId) ?? null;
          if (card) this.syncDraftFromCard(card, cx);
        } else if (this.modalMode === "blocked") {
          const card = loaded.cards.find((c) => c.id === this.blockingCardId) ?? null;
          if (card && !this.blockedReasonInput.value()) {
            this.blockedReasonInput.set_value(card.blockReason || "");
          }
        }
      } catch (err) {
        this.error = err?.message || String(err);
      } finally {
        this.loading = false;
        cx.notify();
      }
    });

    cx.spawn(async (cx) => {
      try {
        const activeMachine = spaces().find((s) => s.active)?.machine ?? null;
        await Promise.allSettled([loadAgents(activeMachine), loadModels(activeMachine)]);
        cx.notify();
      } catch {
        // Cached or empty agents/models list remains usable.
      }
    });

    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "focus") this.handle.focus();
        else if (cmd === "new" && !this.modalMode) this.openDetailsModal(null, "backlog", cx);
        else if (cmd.startsWith("search-model:") && this.modalMode === "details") {
          this.modelFilterQuery = cmd.slice("search-model:".length);
          this.modelHighlightIndex = 0;
          this.detailsModelFilterInput.set_value(this.modelFilterQuery);
        }
        cx.notify();
      }
    });
  }

  async close() {
    if (!checking() && !this.modalMode && props()?.overlay) {
      setShared("herdr-plus.kanban.overlay.open", false);
    }
  }

  activeBoard() {
    const fromShared = shared(boardSharedKey(this.boardId));
    if (fromShared && fromShared.version === 1 && Array.isArray(fromShared.cards)) {
      if ((fromShared.revision ?? 0) >= (this.board?.revision ?? 0)) {
        this.board = fromShared;
      }
    }
    return this.board;
  }

  async persist(nextBoard, cx, { optimistic = true } = {}) {
    this.saving = true;
    this.error = "";
    if (optimistic) {
      setShared(boardSharedKey(this.boardId), nextBoard);
      this.board = nextBoard;
    }
    cx.notify();
    try {
      const saved = await saveBoard(nextBoard);
      this.board = saved;
      this.lastSavedRevision = saved.revision;
      return true;
    } catch (err) {
      this.error = err?.message || String(err);
      return false;
    } finally {
      this.saving = false;
      cx.notify();
    }
  }

  runObservation(cx) {
    if (checking() || this.observing || this.loading || this.saving) return;
    const board = this.activeBoard();
    const draft = cloneBoard(board);
    const changed = observeTerminals(draft, terminals(), panes(), agents());
    if (!changed) return;
    this.board = draft;
    this.observing = true;
    cx.spawn(async (cx) => {
      try {
        const saved = await saveBoard(draft);
        this.board = saved;
        this.lastSavedRevision = saved.revision;
      } catch (err) {
        this.error = err?.message || String(err);
      } finally {
        this.observing = false;
        cx.notify();
      }
    });
  }

  agentCatalog(machine = null) {
    const activeMachine = machine ?? (spaces().find((s) => s.active)?.machine ?? null);
    return getCachedAgents(activeMachine);
  }

  refreshAgents(cx) {
    this.error = "";
    cx.spawn(async (cx) => {
      try {
        const activeMachine = spaces().find((s) => s.active)?.machine ?? null;
        await Promise.allSettled([loadAgents(activeMachine), loadModels(activeMachine)]);
      } catch (err) {
        this.error = err?.message || String(err);
      }
      cx.notify();
    });
  }

  syncDraftFromCard(card, cx) {
    const activeSpace = spaces().find((s) => s.active);
    const targetMachine = card?.machine ?? activeSpace?.machine ?? null;
    const catalog = this.agentCatalog(targetMachine);
    if ((!catalog.length || !hasCachedModels(targetMachine)) && !checking()) {
      this.refreshAgents(cx);
    }
    const installed = catalog.filter((a) => a.installed);
    const defaultAgent = installed.find((a) => a.key === "copilot" || a.key === "opencode") ?? installed[0] ?? null;

    if (card) {
      this.draft = {
        title: card.title,
        description: card.description,
        spaceId: card.spaceId || "",
        folder: card.folder || "",
        machine: card.machine ?? null,
        launchMode: card.launchMode || "tab",
        worktreeBranch: card.worktreeBranch || "",
        agentKey: card.agentKey || "",
        agentName: card.agentName || "",
        agentArgv: Array.isArray(card.agentArgv) ? [...card.agentArgv] : [],
        model: card.model || "auto",
        sessionProfile: card.sessionProfile || "interactive-assisted",
      };
    } else {
      this.draft = {
        title: "",
        description: "",
        spaceId: activeSpace?.id || "",
        folder: spaceLiveFolder(activeSpace) || "",
        machine: activeSpace?.machine ?? null,
        launchMode: "tab",
        worktreeBranch: "",
        agentKey: defaultAgent?.key ?? "",
        agentName: defaultAgent?.name ?? "",
        agentArgv: defaultAgent?.run ? [...defaultAgent.run] : [],
        model: "auto",
        sessionProfile: "interactive-assisted",
      };
    }

    this.modelFilterQuery = "";
    this.modelHighlightIndex = 0;
    this.mentionTrigger = null;
    this.mentionDismissed = null;
    this.mentionHighlightKey = null;
    this.mentionHovered = false;
    this.detailsModelFilterInput.set_value("");
    this.detailsTitleInput.set_value(this.draft.title);
    this.syncingDraft = true;
    try {
      this.detailsDescInput.set_value(this.draft.description);
    } finally {
      this.syncingDraft = false;
    }
    this.detailsBranchInput.set_value(this.draft.worktreeBranch);
    if (!card?.runId && !checking()) {
      cx.timer.after(60, () => this.detailsTitleInput.focus());
    }
  }

  openDetailsModal(card, defaultStatus = "backlog", _cx) {
    this.statusMenuCardId = null;
    openOverlay({
      mod: "herdr-plus-kanban",
      kind: "dialog",
      width: 680,
      height: 0.86,
      props: {
        modal: "details",
        boardId: this.boardId,
        cardId: card?.id || "",
        defaultStatus: defaultStatus === "ready" ? "ready" : "backlog",
      },
    });
  }

  closeModal(cx) {
    if (this.modalMode && props()?.overlay) {
      closeOverlay(props().overlay);
      return;
    }
    this.modal = null;
    this.dialogError = "";
    this.editingCardId = "";
    this.blockingCardId = "";
    cx.notify();
  }

  saveTaskModal(cx) {
    const board = this.activeBoard();
    const existing = this.editingCardId ? board.cards.find((c) => c.id === this.editingCardId) : null;
    if (existing?.runId) {
      this.closeModal(cx);
      return;
    }

    this.dialogError = "";
    const title = this.detailsTitleInput.value();
    const description = this.detailsDescInput.value();
    const worktreeBranch = this.detailsBranchInput.value();

    const draft = cloneBoard(board);
    try {
      if (existing) {
        const card = findCard(draft, existing.id);
        editCard(card, {
          title,
          description,
          spaceId: this.draft.spaceId,
          folder: this.draft.folder,
          machine: this.draft.machine,
          launchMode: this.draft.launchMode,
          worktreeBranch,
          model: this.draft.model || "auto",
          sessionProfile: this.draft.sessionProfile,
        });
        assignCard(card, {
          agentKey: this.draft.agentKey,
          agentName: this.draft.agentName,
          agentArgv: this.draft.agentArgv,
          model: this.draft.model || "auto",
          spaceId: this.draft.spaceId,
          folder: this.draft.folder,
          machine: this.draft.machine,
        });
      } else {
        createCard(draft, {
          title,
          description,
          status: this.creatingStatus,
          spaceId: this.draft.spaceId,
          folder: this.draft.folder,
          machine: this.draft.machine,
          launchMode: this.draft.launchMode,
          worktreeBranch,
          agentKey: this.draft.agentKey,
          agentName: this.draft.agentName,
          agentArgv: this.draft.agentArgv,
          model: this.draft.model || "auto",
          sessionProfile: this.draft.sessionProfile,
        });
      }
    } catch (err) {
      this.dialogError = err?.message || String(err);
      cx.notify();
      return;
    }

    this.modal = null;
    this.editingCardId = "";
    cx.spawn(async (cx) => {
      await this.persist(draft, cx);
      if (this.modalMode && props()?.overlay) closeOverlay(props().overlay);
    });
  }

  requestMove(card, targetStatus, cx) {
    this.statusMenuCardId = null;
    if (card.status === targetStatus) return;
    if (targetStatus === "blocked") {
      openOverlay({
        mod: "herdr-plus-kanban",
        kind: "dialog",
        width: 460,
        height: 260,
        props: {
          modal: "blocked",
          boardId: this.boardId,
          cardId: card.id,
        },
      });
      return;
    }

    const draft = cloneBoard(this.activeBoard());
    try {
      const target = findCard(draft, card.id);
      moveCard(target, { status: targetStatus });
    } catch (err) {
      this.error = err?.message || String(err);
      cx.notify();
      return;
    }
    cx.spawn(async (cx) => {
      await this.persist(draft, cx);
    });
  }

  confirmBlockedModal(cx) {
    const reason = this.blockedReasonInput.value();
    const draft = cloneBoard(this.activeBoard());
    try {
      const card = findCard(draft, this.blockingCardId);
      moveCard(card, { status: "blocked", blockReason: reason });
    } catch (err) {
      this.dialogError = err?.message || String(err);
      cx.notify();
      return;
    }
    this.modal = null;
    this.blockingCardId = "";
    this.dialogError = "";
    cx.spawn(async (cx) => {
      await this.persist(draft, cx);
      if (this.modalMode && props()?.overlay) closeOverlay(props().overlay);
    });
  }

  archiveCardAction(card, cx) {
    this.statusMenuCardId = null;
    const draft = cloneBoard(this.activeBoard());
    let target;
    try {
      target = findCard(draft, card.id);
      archiveCard(target);
    } catch (err) {
      this.error = err?.message || String(err);
      cx.notify();
      return;
    }
    cx.spawn(async (cx) => {
      if (!await this.persist(draft, cx)) return;
      try {
        closeCardPane(target, panes(), (pane) => run("pane.close", { pane }));
      } catch (err) {
        this.error = `Card archived, but its pane could not be closed: ${err?.message || String(err)}`;
        cx.notify();
      }
    });
  }

  startCardAction(card, cx) {
    if (this.pendingCards.has(card.id)) return;
    this.statusMenuCardId = null;
    this.error = "";
    const draft = cloneBoard(this.activeBoard());
    let runId = "";
    let reservedCard;
    try {
      reservedCard = findCard(draft, card.id);
      reserveRun(reservedCard);
      runId = reservedCard.runId;
    } catch (err) {
      this.error = err?.message || String(err);
      cx.notify();
      return;
    }

    this.pendingCards.add(card.id);
    cx.spawn(async (cx) => {
      await this.persist(draft, cx);
      try {
        const binding = await startCardSession(this.boardId, reservedCard, cx);
        const after = cloneBoard(this.activeBoard());
        const target = findCard(after, card.id);
        bindRun(target, runId, binding);
        await this.persist(after, cx);
      } catch (err) {
        const after = cloneBoard(this.activeBoard());
        const target = after.cards.find((c) => c.id === card.id);
        if (target) {
          const msg = err?.message || String(err);
          failRun(target, runId, msg, msg.includes("Timed out"));
          await this.persist(after, cx);
        }
        this.error = err?.message || String(err);
      } finally {
        this.pendingCards.delete(card.id);
        cx.notify();
      }
    });
  }

  recoverCardAction(card, cx) {
    const found = recoverAgent(card);
    if (!found) {
      this.error = "No matching live terminal found for this task. Check open spaces/tabs before starting a new one.";
      cx.notify();
      return;
    }
    const draft = cloneBoard(this.activeBoard());
    const target = findCard(draft, card.id);
    target.terminal = found.terminal;
    target.paneId = found.paneId;
    target.tabId = found.tabId;
    if (found.spaceId) target.spaceId = found.spaceId;
    target.activity = "working";
    target.monitorError = "";
    cx.spawn(async (cx) => {
      await this.persist(draft, cx);
    });
  }

  openCardAction(card, cx) {
    if (this.pendingCards.has(card.id)) return;
    const current = findCard(this.activeBoard(), card.id);
    const terminalIsLive = terminals().some((t) => t.address === current.terminal && t.state === "live");
    if (!terminalIsLive || !openAgent(current)) return;
    const overlay = props()?.overlay;
    if (!current.archived) {
      if (overlay) closeOverlay(overlay);
      return;
    }

    this.pendingCards.add(card.id);
    cx.spawn(async (cx) => {
      try {
        const draft = cloneBoard(this.activeBoard());
        unarchiveCard(findCard(draft, card.id));
        if (await this.persist(draft, cx, { optimistic: false }) && overlay) closeOverlay(overlay);
      } finally {
        this.pendingCards.delete(card.id);
        cx.notify();
      }
    });
  }

  reopenCardAction(card, cx) {
    if (this.pendingCards.has(card.id)) return;
    const current = findCard(this.activeBoard(), card.id);
    const terminalIsLive = terminals().some((t) => t.address === current.terminal && t.state === "live");
    if (!reopenActivity(current, terminalIsLive)) return;
    this.pendingCards.add(card.id);
    this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      let reopened;
      try {
        const binding = await reopenCardSession(this.boardId, current, cx);
        const draft = cloneBoard(this.activeBoard());
        const target = findCard(draft, current.id);
        const wasArchived = target.archived;
        bindRun(target, current.runId, binding, { reopened: true });
        if (await this.persist(draft, cx, { optimistic: !wasArchived })) reopened = target;
      } catch (err) {
        this.error = err?.message || String(err);
      } finally {
        this.pendingCards.delete(card.id);
        cx.notify();
      }
      if (reopened && openAgent(reopened) && props()?.overlay) closeOverlay(props().overlay);
    });
  }

  pickFolderAction(cx) {
    cx.spawn(async (cx) => {
      try {
        const picked = await pickFolder({ prompt: "Choose task folder" });
        if (picked) {
          this.draft.folder = picked;
          this.mentionDismissed = null;
          if (this.mentionTrigger) {
            this.refreshMentionTrigger(cx, { resetHighlight: true });
          }
          cx.notify();
        }
      } catch (err) {
        this.dialogError = err?.message || String(err);
        cx.notify();
      }
    });
  }

  statusColor(status, t) {
    if (status === "running") return t.working;
    if (status === "blocked") return t.blocked;
    if (status === "done") return t.done;
    if (status === "ready") return t.accent;
    return t.dim;
  }

  renderAgentBadge(card, t, catalog) {
    const agent = catalog.find((a) => a.key === card.agentKey);
    const label = card.agentName || agent?.name || card.agentKey || "Unassigned";
    const icon = agent?.icon;
    return h_flex()
      .px(6)
      .py(2)
      .gap(5)
      .items_center()
      .rounded(RADIUS.sm)
      .bg(t.surface)
      .when(true, (el) => stroke(el, t))
      .when(Boolean(icon), (el) =>
        el.child(agent.tint ? svg(icon).size(12).flex_none().text_color(t.foreground) : image(icon).size(12).flex_none()),
      )
      .child(div().text_size(11).text_color(card.agentKey ? t.foreground : t.dim).truncate().max_w(110).child(label));
  }

  isUnread(card, termSet) {
    return terminalIsLiveFor(card, termSet) && Boolean(this.readByAddr?.get(card.terminal)?.unread);
  }

  markAllRead(cards, cx) {
    const seen = new Set();
    for (const card of cards) {
      if (seen.has(card.terminal)) continue;
      seen.add(card.terminal);
      this.setChatRead(card.terminal, true, cx);
    }
  }

  setChatRead(address, read, cx) {
    const info = this.readByAddr?.get(address);
    if (!info) return;
    cx.spawn(async (cx) => {
      try {
        const result = await hc(["label", address, `herdr.seen=${read ? info.turn : info.turn - 1}`]);
        if (result.code !== 0) throw new Error(result.stderr.trim() || `hc exited with code ${result.code}`);
      } catch (error) {
        notify({ title: `Couldn't mark chat ${read ? "read" : "unread"}`, body: String(error), level: "error" });
      }
      cx.notify();
    });
  }

  renderCard(card, t, catalog, spaceMap, termSet, cx) {
    const chatRead = terminalIsLiveFor(card, termSet) ? this.readByAddr?.get(card.terminal) ?? null : null;
    const isPending = this.pendingCards.has(card.id);
    const terminalIsLive = termSet.has(card.terminal);
    const resumableActivity = reopenActivity(card, terminalIsLive);
    const activity = resumableActivity || card.activity;
    const isStarting = activity === "starting";
    const canStart = !card.archived && !card.runId && (["backlog", "ready"].includes(card.status) || (activity === "exited" && card.status !== "done"));
    const canReopen = Boolean(resumableActivity);
    const canArchive = !card.archived && (!card.runId || card.status === "done" || ["closed", "exited"].includes(activity));
    const hasLiveTerminal = !canReopen && terminalIsLive;
    const spaceObj = card.spaceId ? spaceMap.get(card.spaceId) : null;
    const placeLabel = spaceObj?.name || shortPath(card.folder) || "Active space";
    const stop = (_e, cx) => cx.stop_propagation();

    const btn = (id, label, onClick, opts = {}) => {
      const primary = Boolean(opts.primary);
      const disabled = Boolean(opts.disabled);
      return div()
        .id(id)
        .px(8)
        .py(4)
        .rounded(RADIUS.sm)
        .text_size(11.5)
        .font_medium()
        .when(!disabled, (el) => el.cursor_pointer())
        .when(disabled, (el) => el.cursor_default())
        .bg(primary ? (disabled ? t.raised : t.solid) : t.surface)
        .text_color(primary ? (disabled ? t.dim : t.solid_foreground) : (disabled ? t.dim : t.foreground))
        .when(true, (el) => stroke(el, { ...t, border: primary ? (disabled ? t.border : t.solid) : t.border }))
        .when(!disabled, (el) => el.hover((s) => s.bg(primary ? t.accent : t.hover)))
        .on_mouse_down("left", stop)
        .when(!disabled, (el) => el.on_click(onClick))
        .when(Boolean(opts.tooltip), (el) => el.tooltip(opts.tooltip))
        .child(label);
    };

    const activityColor =
      activity === "working" || activity === "starting"
        ? t.working
        : activity === "blocked" || activity === "exited"
          ? t.blocked
          : activity === "done" && card.status === "done"
            ? t.done
            : t.muted;

    const activityText =
      card.status === "running" && activity === "idle"
        ? "Idle — waiting for you"
        : card.status === "running" && activity === "done"
          ? "Turn finished — goal not reported"
          : activity === "closed" ? "Tab closed" : activity || (card.runId ? "active" : "");

    const descPreview = card.description
      ? (card.description.length > 140 ? `${card.description.slice(0, 137)}…` : card.description)
      : "";

    const summaryPreview = card.summary
      ? (card.summary.length > 180 ? `${card.summary.slice(0, 177)}…` : card.summary)
      : "";

    const showLiveTitle = Boolean(card.liveTitle && card.liveTitle !== card.title && card.liveTitle !== card.terminal);
    const menuOpen = this.statusMenuCardId === card.id;

    return v_flex()
      .id(`card-${card.id}`)
      .w_full()
      .p(10)
      .gap(8)
      .rounded(RADIUS.md)
      .bg(t.background)
      .when(true, (el) => stroke(el, t, this.draggingCardId === card.id))
      .when(Boolean(chatRead?.unread), (el) => el.border_color(t.done))
      .hover((s) => s.border_color(strokeColor(t, "field")))
      .on_mouse_down("left", (_e, cx) => {
        if (isPending || isStarting) return;
        this.draggingCardId = card.id;
        cx.notify();
      })
      .child(
        v_flex()
          .gap(4)
          .child(
            div()
              .id(`card-title-${card.id}`)
              .text_size(13)
              .font_semibold()
              .text_color(t.foreground)
              .cursor_pointer()
              .hover((s) => s.text_color(t.accent))
              .on_mouse_down("left", stop)
              .on_click((_e, cx) => this.openDetailsModal(card, card.status, cx))
              .child(card.title),
          )
          .when(Boolean(descPreview), (el) =>
            el.child(div().text_size(11.5).text_color(t.muted).child(descPreview)),
          ),
      )
      .child(
        h_flex()
          .gap(5)
          .flex_wrap()
          .items_center()
          .child(this.renderAgentBadge(card, t, catalog))
          .when(card.archived, (el) =>
            el.child(
              div()
                .px(6)
                .py(2)
                .rounded(RADIUS.sm)
                .bg(t.raised)
                .when(true, (el) => stroke(el, t))
                .text_size(10.5)
                .text_color(t.dim)
                .child("Archived"),
            ),
          )
          .when(Boolean(card.model && card.model !== "auto"), (el) => {
            const shortModel = card.model.startsWith("github-copilot/")
              ? card.model.slice("github-copilot/".length)
              : card.model;
            return el.child(
              div()
                .px(6)
                .py(2)
                .rounded(RADIUS.sm)
                .bg(t.surface)
                .when(true, (el) => stroke(el, t))
                .text_size(10.5)
                .text_color(t.muted)
                .truncate()
                .max_w(130)
                .tooltip(card.model)
                .child(shortModel),
            );
          })
          .child(
            h_flex()
              .px(6)
              .py(2)
              .gap(4)
              .items_center()
              .rounded(RADIUS.sm)
              .bg(t.surface)
              .when(true, (el) => stroke(el, t))
              .child(svg("mods/herdr-plus-kanban/icons/folder.svg").size(11).text_color(t.dim))
              .child(div().text_size(11).text_color(t.muted).truncate().max_w(120).child(placeLabel)),
          )
          .when(card.launchMode === "worktree", (el) =>
            el.child(
              h_flex()
                .px(6)
                .py(2)
                .gap(4)
                .items_center()
                .rounded(RADIUS.sm)
                .bg(t.surface)
                .when(true, (el) => stroke(el, t))
                .child(svg("mods/herdr-plus-kanban/icons/branch.svg").size(11).text_color(t.accent))
                .child(div().text_size(10.5).text_color(t.accent).child("worktree")),
            ),
          ),
      )
      .when(Boolean(card.runId), (el) =>
        el.child(
          v_flex()
            .gap(3)
            .p(7)
            .rounded(RADIUS.sm)
            .bg(t.surface)
            .when(true, (el) => stroke(el, t))
            .child(
              h_flex()
                .gap(6)
                .items_center()
                .when(activity === "working" || activity === "starting", (e2) =>
                  e2.child(svg("mods/herdr-plus-kanban/icons/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)),
                )
                .when(activity !== "working" && activity !== "starting", (e2) =>
                  e2.child(div().size(7).flex_none().rounded(RADIUS.sm).bg(activityColor)),
                )
                .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(activityColor).child(activityText))
                .when(Boolean(chatRead), (e2) =>
                  e2.child(
                    div()
                      .id(`read-${card.id}`)
                      .px(5)
                      .py(1)
                      .rounded(RADIUS.sm)
                      .cursor_pointer()
                      .text_size(10.5)
                      .font_semibold()
                      .bg(chatRead.unread ? t.done + "26" : t.raised)
                      .text_color(chatRead.unread ? t.done : t.dim)
                      .tooltip(chatRead.unread ? "New activity since you last checked. Click to mark read." : "Chat read. Click to mark unread.")
                      .on_mouse_down("left", stop)
                      .on_click((_e, cx2) => this.setChatRead(card.terminal, chatRead.unread, cx2))
                      .child(chatRead.unread ? "Unread" : "Read"),
                  ),
                )
                .when(Boolean(card.terminal), (e2) =>
                  e2.child(
                    div()
                      .px(5)
                      .py(1)
                      .rounded(RADIUS.sm)
                      .bg(t.raised)
                      .text_size(10.5)
                      .text_color(t.dim)
                      .child(card.terminal),
                  ),
                ),
            )
            .when(showLiveTitle, (e2) =>
              e2.child(div().text_size(11).text_color(t.dim).truncate().child(card.liveTitle)),
            ),
        ),
      )
      .when(Boolean(summaryPreview), (el) =>
        el.child(div().text_size(11.5).text_color(t.muted).tooltip(card.summary).child(summaryPreview)),
      )
      .when(card.status === "blocked" && Boolean(card.blockReason), (el) =>
        el.child(
          div()
            .p(7)
            .rounded(RADIUS.sm)
            .bg(t.surface)
            .when(true, (el) => stroke(el, t, "error"))
            .text_size(11.5)
            .text_color(t.blocked)
            .child(card.blockReason),
        ),
      )
      .child(
        h_flex()
          .gap(5)
          .flex_wrap()
          .items_center()
          .when(canStart, (el) =>
            el.child(
              btn(
                `start-${card.id}`,
                isPending ? "Starting…" : activity === "exited" ? "Retry" : "Start",
                (_e, cx) => this.startCardAction(card, cx),
                {
                  primary: true,
                  disabled: isPending || !card.agentKey,
                  tooltip: card.agentKey ? "Launch agent in a new tab or worktree" : "Choose an agent in task details first",
                },
              ),
            ),
          )
          .when(canReopen, (el) => el.child(btn(`reopen-${card.id}`, isPending ? "Reopening…" : "Reopen agent",
            (_e, cx) => this.reopenCardAction(card, cx), { primary: true, disabled: isPending, tooltip: "Resume the same session without resending the task" })))
          .child(
            btn(
              `details-${card.id}`,
              card.runId ? "Details" : "Assign / edit",
              (_e, cx) => this.openDetailsModal(card, card.status, cx),
            ),
          )
          .when(hasLiveTerminal, (el) =>
            el.child(
              btn(`open-${card.id}`, "Open agent", (_e, cx) => this.openCardAction(card, cx), { disabled: isPending }),
            ),
          )
          .when(!canReopen && !hasLiveTerminal && Boolean(card.runId) && !isStarting, (el) =>
            el.child(
              btn(`recover-${card.id}`, "Find agent", (_e, cx) => this.recoverCardAction(card, cx)),
            ),
          )
          .child(
            Popup.new(
              `move-popup-${card.id}`,
              h_flex()
                .id(`move-btn-${card.id}`)
                .px(7)
                .py(4)
                .gap(4)
                .items_center()
                .rounded(RADIUS.sm)
                .bg(t.surface)
                .when(true, (el) => stroke(el, t, menuOpen))
                .text_size(11)
                .text_color(t.muted)
                .when(!isPending && !isStarting, (el) => el.cursor_pointer())
                .when(isPending || isStarting, (el) => el.cursor_default())
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_mouse_down("left", stop)
                .on_click((_e, cx) => {
                  if (isPending || isStarting) return;
                  this.statusMenuCardId = menuOpen ? null : card.id;
                  cx.stop_propagation();
                  cx.notify();
                })
                .child(STATUS_LABELS[card.status])
                .child(svg("mods/herdr-plus-kanban/icons/chevron-down.svg").size(11).text_color(t.dim)),
            )
              .anchor("top_left")
              .when(menuOpen, (el) =>
                el.content(
                  v_flex()
                    .id(`move-menu-${card.id}`)
                    .w(136)
                    .p(4)
                    .gap(2)
                    .rounded(RADIUS.md)
                    .bg(t.popover)
                    .when(true, (el) => stroke(el, t))
                    .shadow_md()
                    .on_mouse_down("left", stop)
                    .children(
                      STATUSES.map((st) =>
                        h_flex()
                          .id(`move-${card.id}-${st}`)
                          .px(8)
                          .py(5)
                          .gap(6)
                          .items_center()
                          .rounded(RADIUS.sm)
                          .cursor_pointer()
                          .bg(st === card.status ? t.selected : t.popover)
                          .hover((s) => s.bg(t.hover))
                          .on_click((_e, cx) => this.requestMove(card, st, cx))
                          .child(div().size(6).rounded(RADIUS.xs).bg(this.statusColor(st, t)))
                          .child(div().text_size(11.5).text_color(t.foreground).child(STATUS_LABELS[st])),
                      ),
                    ),
                ),
              ),
          )
          .when(canArchive, (el) =>
            el.child(
              div()
                .id(`archive-${card.id}`)
                .flex_none()
                .size(26)
                .flex()
                .items_center()
                .justify_center()
                .rounded(RADIUS.sm)
                .bg(t.surface)
                .when(true, (el) => stroke(el, t))
                .cursor_pointer()
                .hover((s) => s.bg(t.hover))
                .on_mouse_down("left", stop)
                .on_click((_e, cx) => this.archiveCardAction(card, cx))
                .tooltip("Archive card")
                .child(svg("mods/herdr-plus-kanban/icons/archive.svg").size(13).text_color(t.foreground)),
            ),
          ),
      );
  }

  renderColumn(status, visibleCards, allCardsCount, t, catalog, spaceMap, termSet, cx) {
    const label = STATUS_LABELS[status];
    const colCards = visibleCards.filter((c) => c.status === status);
    const colUnread = colCards.filter((c) => this.isUnread(c, termSet)).length;
    const isDropTarget = Boolean(this.draggingCardId && this.dragOverStatus === status);

    return v_flex()
      .id(`col-${status}`)
      .flex_1()
      .min_w(210)
      .h_full()
      .min_h(0)
      .rounded(RADIUS.md)
      .bg(t.chrome)
      .when(true, (el) => stroke(el, t, isDropTarget))
      .on_hover((hovered, cx) => {
        if (!this.draggingCardId) return;
        const next = hovered ? status : (this.dragOverStatus === status ? null : this.dragOverStatus);
        if (next !== this.dragOverStatus) {
          this.dragOverStatus = next;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        if (!this.draggingCardId) return;
        const cardId = this.draggingCardId;
        this.draggingCardId = null;
        this.dragOverStatus = null;
        const card = this.activeBoard().cards.find((c) => c.id === cardId);
        if (card && card.status !== status) {
          this.requestMove(card, status, cx);
        } else {
          cx.notify();
        }
      })
      .child(
        h_flex()
          .h(38)
          .flex_none()
          .px(11)
          .gap(7)
          .items_center()
          .border_b(1)
          .border_color(strokeColor(t))
          .child(div().size(8).rounded(RADIUS.sm).bg(this.statusColor(status, t)))
          .child(div().font_semibold().text_size(12.5).text_color(t.foreground).child(label))
          .child(
            div()
              .px(6)
              .py(1)
              .rounded(RADIUS.sm)
              .bg(t.surface)
              .text_size(11)
              .text_color(t.muted)
              .child(String(colCards.length)),
          )
          .when(colUnread > 0, (el) =>
            el.child(
              div()
                .px(6)
                .py(1)
                .rounded(RADIUS.sm)
                .bg(t.done + "26")
                .text_size(11)
                .text_color(t.done)
                .tooltip("Cards with unread chat activity")
                .child(`${colUnread} unread`),
            ),
          )
          .child(div().flex_1())
          .when(status === "backlog" || status === "ready", (el) =>
            el.child(
              div()
                .id(`col-add-${status}`)
                .size(22)
                .flex()
                .items_center()
                .justify_center()
                .rounded(RADIUS.sm)
                .cursor_pointer()
                .text_size(14)
                .text_color(t.muted)
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .tooltip(`Create a task in ${label}`)
                .on_click((_e, cx) => this.openDetailsModal(null, status, cx))
                .child("+"),
            ),
          ),
      )
      .child(
        v_flex()
          .id(`col-scroll-${status}`)
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .on_scroll_wheel((_e, cx) => {
            if (!this.statusMenuCardId) return;
            this.statusMenuCardId = null;
            cx.notify();
          })
          .p(8)
          .gap(8)
          .children(colCards.map((c) => this.renderCard(c, t, catalog, spaceMap, termSet, cx)))
          .when(colCards.length === 0, (el) =>
            el.child(
              div()
                .p(12)
                .rounded(RADIUS.sm)
                .when(true, (el) => stroke(el, t))
                .text_size(11.5)
                .text_color(t.dim)
                .child(status === "backlog" && allCardsCount === 0 ? "Add your first task to get started." : "No tasks"),
            ),
          ),
      );
  }

  moveDetailsFocus(locked, backwards, cx) {
    if (!locked && !backwards && this.detailsInputFocused === "description" && this.mentionHighlightKey?.startsWith("folder:")) {
      const folder = this.getMentionPickerView()?.fileItems.find((item) => item.key === this.mentionHighlightKey);
      if (folder) {
        cx.stop_propagation();
        this.confirmMentionItem(folder, cx);
        return;
      }
    }
    this.mentionTrigger = null;
    this.mentionHighlightKey = null;
    this.mentionHovered = false;
    const fields = locked ? [["cancel"]] : [
      ["title", 0], ["description", 1], ["space", 2], ["folder", 2], ["launch", 3],
      ...(this.draft.launchMode === "worktree" ? [["branch", 3]] : []),
      ["agent", 4], ["searchModel", 5], ...(!this.modelFilterQuery.trim() ? [["model", 5]] : []),
      ["profile", 6], ["cancel"], ["save"],
    ];
    const current = fields.findIndex(([id]) => id === this.detailsInputFocused || this.choiceFocus[id]?.is_focused());
    const index = current === -1 ? (backwards ? fields.length - 1 : 0) :
      (current + (backwards ? -1 : 1) + fields.length) % fields.length;
    const [field, section] = fields[index];
    (this.detailsInputs[field] ?? this.choiceFocus[field]).focus();
    if (section !== undefined) this.detailsScroll.scroll_to_item(section);
    cx.stop_propagation();
    cx.notify();
  }

  moveModelHighlight(step, cx) {
    const query = this.modelFilterQuery.trim().toLowerCase();
    if (!query) return;
    const tokens = query.split(/\s+/);
    const count = Math.min(200, getModelsForAgent(this.draft.agentKey, this.draft.machine)
      .filter((m) => tokens.every((token) => `${m.id} ${m.label}`.toLowerCase().includes(token))).length);
    if (!count) return;
    this.modelHighlightIndex = (this.modelHighlightIndex + step + count) % count;
    this.modelScroll.scroll_to_item(this.modelHighlightIndex);
    cx.stop_propagation();
    cx.notify();
  }

  ensureMentionCatalogs(cx, { retryErrors = false } = {}) {
    if (checking() || !this.mentionTrigger) return;
    const { folder, machine } = effectiveDraftLocation(this.draft);
    const family = agentFamily(this.draft.agentKey);

    if (this.mentionTrigger.files) {
      const fileKey = `${machine ?? ""}\0${folder}`;
      const sameKey = this.mentionFileCache.key === fileKey;
      if (!sameKey || (retryErrors && this.mentionFileCache.status === "error")) {
        const reqId = this.mentionFileCache.reqId + 1;
        this.mentionFileCache = { key: fileKey, status: "loading", files: [], error: "", reqId };
        cx.spawn(async (cx) => {
          const res = await discoverWorkspaceFiles({ folder, machine });
          if (this.mentionFileCache.reqId !== reqId || this.mentionFileCache.key !== fileKey) return;
          Object.assign(this.mentionFileCache, {
            status: res.ok ? "ready" : "error",
            files: res.files ?? [],
            error: res.error || "",
          });
          cx.notify();
        });
      }
      this.searchMentionFiles(this.mentionFileCache, { folder, machine }, cx);
    }

    if (this.mentionTrigger.skills) {
      const skillKey = `${family}\0${machine ?? ""}\0${folder}`;
      const sameKey = this.mentionSkillCache.key === skillKey;
      if (!sameKey || (retryErrors && this.mentionSkillCache.status === "error")) {
        const reqId = this.mentionSkillCache.reqId + 1;
        this.mentionSkillCache = {
          key: skillKey,
          status: "loading",
          skills: [],
          excludedIds: new Set(),
          partial: false,
          error: "",
          reqId,
        };
        const agentKey = this.draft.agentKey;
        cx.spawn(async (cx) => {
          const discover = () => discoverSkills({ agentKey, folder, machine });
          const isCurrent = () => this.mentionSkillCache.reqId === reqId && this.mentionSkillCache.key === skillKey;
          const publish = (res, status) => {
            this.mentionSkillCache = {
              key: skillKey, status, skills: res.skills, excludedIds: res.excludedIds,
              partial: res.partial, error: res.error, reqId,
            };
            cx.notify();
          };
          const first = await discover();
          if (!isCurrent()) return;
          // A cold OpenCode catalog can be empty or partially populated while it indexes.
          const refresh = first.ok && (!family || family === "opencode");
          publish(first, refresh ? "loading" : first.ok ? "ready" : "error");
          if (!refresh) return;

          await cx.sleep(1500);
          if (!isCurrent()) return;
          const latest = await discover();
          if (!isCurrent()) return;
          const result = latest.ok || !first.skills.length ? latest : first;
          publish(result, result.ok ? "ready" : "error");
        });
      }
    }
  }

  refreshMentionTrigger(cx, { resetHighlight = true } = {}) {
    if (this.syncingDraft || (this.detailsInputFocused !== "description" && !this.mentionHovered)) {
      this.mentionTrigger = null;
      this.mentionHighlightKey = null;
      return false;
    }
    const text = this.detailsDescInput.value();
    const sel = this.detailsDescInput.selected_range();
    const next = detectTriggerAtCaret(text, sel, this.draft.agentKey);
    if (!next) {
      const changed = Boolean(this.mentionTrigger);
      this.mentionTrigger = null;
      this.mentionDismissed = null;
      this.mentionHighlightKey = null;
      this.mentionHovered = false;
      return changed;
    }
    if (this.mentionDismissed && this.mentionDismissed.start === next.start && this.mentionDismissed.sigil === next.sigil) {
      const changed = Boolean(this.mentionTrigger);
      this.mentionTrigger = null;
      this.mentionHighlightKey = null;
      return changed;
    }
    this.mentionDismissed = null;
    const prev = this.mentionTrigger;
    const queryChanged = !prev || prev.start !== next.start || prev.sigil !== next.sigil ||
      prev.query !== next.query || prev.files !== next.files || prev.skills !== next.skills;
    this.mentionTrigger = next;
    if (resetHighlight && queryChanged) {
      this.mentionHighlightKey = null;
    }
    this.ensureMentionCatalogs(cx, { retryErrors: !prev || prev.start !== next.start || prev.sigil !== next.sigil });
    return queryChanged || !prev;
  }

  syncMentionFromCursor(cx) {
    if (!this.mentionTrigger || this.detailsInputFocused !== "description") return;
    if (this.refreshMentionTrigger(cx, { resetHighlight: true })) {
      cx.notify();
    }
  }

  searchMentionFiles(cache, location, cx) {
    const query = this.mentionTrigger.query.trim();
    if (!query) {
      cache.search = null;
      return;
    }
    if (cache.search?.query === query) return;

    const search = { query, result: null };
    cache.search = search;
    const isCurrent = () => this.mentionFileCache === cache && cache.search === search;
    cx.timer.after(250, (cx) => {
      if (!isCurrent()) return;
      cx.spawn(async (cx) => {
        let result = await searchWorkspacePaths({ ...location, query });
        if (!isCurrent()) return;
        if (result.fallback) {
          // A machine without Python can still use the existing bounded file list.
          const scan = cache.status === "loading" ? await discoverWorkspaceFiles(location) : cache;
          if (!isCurrent()) return;
          const matches = await searchWorkspaceFileCatalog(scan.files, query.toLowerCase(), async () => {
            await cx.sleep(1);
            return isCurrent();
          });
          if (matches === null || !isCurrent()) return;
          result = {
            items: filterPickerItems(query, matches, [], { files: true }).fileItems,
            error: scan.error,
          };
        }
        search.result = result;
        cx.notify();
      });
    });
  }

  getMentionPickerView() {
    const trigger = this.mentionTrigger;
    if (!trigger) return null;
    const { folder, machine } = effectiveDraftLocation(this.draft);
    const family = agentFamily(this.draft.agentKey);
    const fileKey = `${machine ?? ""}\0${folder}`;
    const skillKey = `${family}\0${machine ?? ""}\0${folder}`;
    const fileCache = this.mentionFileCache.key === fileKey ? this.mentionFileCache : null;
    const skillCache = this.mentionSkillCache.key === skillKey ? this.mentionSkillCache : null;
    const skillInput = skillCache && skillCache.status !== "loading"
      ? {
          ok: skillCache.status === "ready",
          skills: skillCache.skills,
          excludedIds: skillCache.excludedIds,
          partial: skillCache.partial,
        }
      : (skillCache?.skills ?? []);
    const query = trigger.query.trim();
    const files = fileCache?.files ?? [];
    const search = fileCache?.search?.query === query ? fileCache.search.result : null;
    const filtered = filterPickerItems(trigger.query, query && files.length > FILE_SEARCH_BATCH_SIZE ? [] : files, skillInput, {
      files: trigger.files,
      skills: trigger.skills,
    });
    const fileItems = search ? search.items : filtered.fileItems;
    return {
      trigger, folder, machine, skillCache, fileItems, skillItems: filtered.skillItems,
      items: [...fileItems, ...filtered.skillItems],
      searchingFiles: trigger.files && (query ? !search : !fileCache || fileCache.status === "loading"),
      fileError: query ? search?.error : fileCache?.error,
      filesLimited: search?.limited,
    };
  }

  buildMentionListSpec(view) {
    const groups = [];
    if (view.trigger.files) {
      const error = Boolean(view.fileError);
      const status = view.searchingFiles ? "Searching workspace files…" : (view.fileError || "No matching files or folders.");
      groups.push({ kind: "file", label: "Files", items: view.fileItems, status, error, limited: view.filesLimited });
    }
    if (view.trigger.skills) {
      const error = view.skillCache?.status === "error";
      const status = !view.skillCache || view.skillCache.status === "loading"
        ? "Loading skills…"
        : error ? (view.skillCache.error || "Skill discovery unavailable.") : "No matching skills.";
      groups.push({ kind: "skill", label: "Skills", items: view.skillItems, status, error });
    }
    const longest = Math.max(0, ...groups.map((group) => group.items.length));
    const bothColumns = groups.length === 2 && groups.every((group) => group.items.length > 0);
    return { groups, longest, bothColumns };
  }

  moveMentionHighlight(step, cx, axis = "row") {
    const view = this.getMentionPickerView();
    if (!view) return;
    const groups = this.buildMentionListSpec(view).groups.filter((group) => group.items.length);
    const column = groups.findIndex((group) => group.items.some((item) => item.key === this.mentionHighlightKey));
    const current = groups[column];
    const row = current?.items.findIndex((item) => item.key === this.mentionHighlightKey) ?? -1;
    if (axis === "column" && (!current || groups.length < 2)) return;

    const group = axis === "column" ? (groups[column + step] ?? current) : (current ?? groups[0]);
    if (!group) return;
    const count = group.items.length;
    const nextRow = axis === "column" ? Math.min(row, count - 1)
      : row === -1 ? (step > 0 ? 0 : count - 1) : (row + step + count) % count;
    this.mentionHighlightKey = group.items[nextRow].key;
    this.mentionScrolls[group.kind].scroll_to_item(nextRow + Number(group.error));
    cx.stop_propagation();
    cx.notify();
  }

  confirmHighlightedMention(cx) {
    const view = this.getMentionPickerView();
    if (!view || !this.mentionHighlightKey) return;
    const item = view.items.find((it) => it.key === this.mentionHighlightKey);
    if (!item) return;
    cx.stop_propagation();
    this.confirmMentionItem(item, cx);
  }

  confirmMentionItem(item, cx) {
    const trigger = this.mentionTrigger;
    if (!trigger || !item) return;
    const live = detectTriggerAtCaret(this.detailsDescInput.value(), this.detailsDescInput.selected_range(), this.draft.agentKey);
    if (!live || live.start !== trigger.start || live.end !== trigger.end || live.sigil !== trigger.sigil || live.query !== trigger.query) {
      this.mentionTrigger = null;
      this.mentionHighlightKey = null;
      this.mentionHovered = false;
      this.detailsDescInput.focus();
      cx.notify();
      return;
    }
    let replacement;
    try {
      replacement = formatPickerSelection(item, this.draft.agentKey, trigger.sigil);
    } catch (err) {
      this.dialogError = err?.message || String(err);
      this.mentionTrigger = null;
      this.mentionHighlightKey = null;
      this.mentionHovered = false;
      cx.notify();
      return;
    }
    const res = replaceTextareaTrigger(this.detailsDescInput, trigger, replacement);
    this.mentionHovered = false;
    this.mentionHighlightKey = null;
    this.mentionTrigger = null;
    if (res.ok) {
      this.draft.description = res.value;
      this.mentionDismissed = item.folder ? null : { start: trigger.start, sigil: trigger.sigil };
    }
    this.detailsDescInput.focus();
    this.detailsInputFocused = "description";
    if (res.ok && item.folder) this.refreshMentionTrigger(cx);
    cx.notify();
  }

  dismissMentionPicker(cx) {
    if (!this.mentionTrigger) return;
    this.mentionDismissed = { start: this.mentionTrigger.start, sigil: this.mentionTrigger.sigil };
    this.mentionTrigger = null;
    this.mentionHighlightKey = null;
    this.mentionHovered = false;
    cx.stop_propagation();
    cx.notify();
  }

  renderMentionPicker(view, spec, t) {
    const skillSigil = skillSigilForAgent(this.draft.agentKey, view.trigger.sigil);
    const folderLabel = view.folder ? shortPath(view.folder) : "(none)";
    const scopeLabel = `${folderLabel}${view.machine ? ` · ${view.machine}` : ""}${this.draft.launchMode === "worktree" ? " (source folder)" : ""}`;
    const listH = Math.min(180, Math.max(1, spec.longest) * 30 + 8);

    return v_flex()
      .id("mention-picker")
      .w_full()
      .rounded(RADIUS.md)
      .bg(t.surface)
      .when(true, (el) => stroke(el, t))
      .on_hover((hovered) => { this.mentionHovered = hovered; })
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); })
      .child(
        h_flex()
          .px(8)
          .py(5)
          .gap(8)
          .items_center()
          .justify_between()
          .border_b(1)
          .border_color(strokeColor(t))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(10.5)
              .text_color(t.dim)
              .when(Boolean(view.folder), (el) => el.tooltip(view.folder))
              .child(`Folder: ${scopeLabel}`),
          )
          .child(
            div()
              .flex_none()
              .text_size(10.5)
              .text_color(t.dim)
              .child(`↑↓ highlight · ${spec.bothColumns ? "←→ switch columns · " : ""}Enter insert · Esc dismiss`),
          ),
      )
      .child(
        h_flex().w_full().children(spec.groups.map((group, index) =>
          this.renderMentionGroup(group, skillSigil, listH, t)
            .when(index > 0, (el) => el.border_l(1).border_color(strokeColor(t))),
        )),
      );
  }

  renderMentionGroup(group, skillSigil, listH, t) {
    const listId = `mention-${group.kind}-list`;
    return v_flex()
      .id(`mention-${group.kind}-group`)
      .flex_1()
      .min_w(0)
      .child(
        h_flex().px(10).py(4).gap(8).justify_between().text_size(10).text_color(t.dim)
          .child(div().font_semibold().child(group.label.toUpperCase()))
          .when(group.limited, (el) => el.child(div().truncate().child("Refine for more results"))),
      )
      .child(
        div().relative().w_full().h(listH)
          .child(
            v_flex()
              .id(listId)
              .role("list_box")
              .accessibility_label(group.label)
              .size_full()
              .p(4)
              .gap(2)
              .overflow_y_scroll()
              .track_scroll(this.mentionScrolls[group.kind])
              .when(group.error || !group.items.length, (el) =>
                el.child(div().px(6).py(5).truncate().text_size(11).text_color(group.error ? t.blocked : t.dim)
                  .tooltip(group.status).child(group.status)),
              )
              .children(group.items.map((item, index) => this.renderMentionOption(item, index, skillSigil, t))),
          )
          .child(Scrollbar.vertical(listId).mode("always").absolute().inset_0()),
      );
  }

  renderMentionOption(item, index, skillSigil, t) {
    const isHighlighted = item.key === this.mentionHighlightKey;
    const isFile = item.kind === "file";
    const primary = isFile ? `${item.path}${item.folder ? "/" : ""}` : `${skillSigil}${item.id}`;
    const description = isFile ? "" : item.description;
    return h_flex()
      .id(`mention-opt-${item.kind}-${index}`)
      .role("list_box_option")
      .aria_selected(isHighlighted)
      .when(isHighlighted, (el) => el.aria_active_descendant())
      .w_full()
      .h(28)
      .flex_none()
      .px(6)
      .gap(6)
      .items_center()
      .rounded(RADIUS.sm)
      .cursor_pointer()
      .bg(isHighlighted ? t.selected : t.surface)
      .hover((s) => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.confirmMentionItem(item, cx);
      })
      .tooltip(description ? `${primary} — ${description}` : primary)
      .child(div().min_w(0).truncate().text_size(11.5).font_medium().text_color(t.foreground).child(primary))
      .when(Boolean(description), (el) =>
        el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.muted).child(description)),
      );
  }

  renderDetailsModal(t, cx) {
    const board = this.activeBoard();
    const card = this.editingCardId ? board.cards.find((c) => c.id === this.editingCardId) : null;
    const locked = Boolean(card?.runId);
    const spaceList = spaces();
    const activeSpace = spaceList.find((s) => s.active);
    const catalog = this.agentCatalog(this.draft.machine ?? activeSpace?.machine ?? null);
    const installedAgents = catalog.filter((a) => a.installed);
    const ring = (s) => s.border_color(strokeColor(t, "active")).bg(t.hover);
    const inputRing = (field) => this.detailsInputFocused === field ? "active" : "field";
    const action = (id) => Button.new(id).flex().items_center().justify_center().tab_index(0).focus(ring);
    // One tab stop per choice group. Arrow keys move the selection and its focus together.
    const choices = (group, options, selectedId, build) => {
      const active = Math.max(0, options.findIndex((option) => option.id === selectedId));
      const handle = this.choiceFocus[group];
      return options.map((option, index) => {
        const selected = option.id === selectedId;
        return build(option, selected)
          .disabled(locked)
          .selected(selected)
          .tab_index(0)
          .tab_stop(!locked && index === active)
          .when(!locked && index === active, (el) => el.track_focus(handle).focus(ring))
          .on_click((_e, cx) => {
            option.select();
            handle.focus();
            cx.notify();
          })
          .on_key_down((e, cx) => {
            if (!handle.is_focused() || index !== active || e.modifiers.platform || e.modifiers.control || e.modifiers.alt) return;
            const step = ["right", "down"].includes(e.key) ? 1 : ["left", "up"].includes(e.key) ? -1 : 0;
            if (!step) return;
            options[(index + step + options.length) % options.length].select();
            cx.stop_propagation();
            cx.notify();
          });
      });
    };
    const pill = ({ id, label }, selected) =>
      Button.new(id)
        .flex()
        .px(9)
        .py(5)
        .gap(5)
        .items_center()
        .rounded(RADIUS.sm)
        .when(true, (el) => stroke(el, t, selected))
        .bg(selected ? t.selected : t.surface)
        .text_size(11.5)
        .text_color(selected ? t.foreground : (locked ? t.dim : t.muted))
        .when(!locked, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)))
        .child(label);

    const radioRow = ({ id, label, subtitle }, selected) => {
      return Button.new(id)
        .flex()
        .justify_start()
        .p(9)
        .gap(9)
        .items_start()
        .rounded(RADIUS.sm)
        .when(true, (el) => stroke(el, t, selected))
        .bg(selected ? t.selected : t.surface)
        .when(!locked, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)))
        .child(
          div()
            .mt(2)
            .size(14)
            .flex_none()
            .rounded_full()
            .when(true, (el) => stroke(el, t, selected ? "active" : "field"))
            .flex()
            .items_center()
            .justify_center()
            .when(selected, (el) => el.child(div().size(8).rounded(RADIUS.sm).bg(t.accent))),
        )
        .child(
          v_flex()
            .gap(2)
            .child(div().text_size(12).font_semibold().text_color(t.foreground).child(label))
            .child(div().text_size(11).text_color(t.muted).child(subtitle)),
        );
    };

    return v_flex()
      .id("kanban-details-dialog")
      .size_full()
      .bg(t.popover)
      .text_color(t.foreground)
      .track_focus(this.handle)
      .key_context("KanbanTaskDetails")
      .on_action("kanban_details_next", (_e, cx) => this.moveDetailsFocus(locked, false, cx))
      .on_action("kanban_details_prev", (_e, cx) => this.moveDetailsFocus(locked, true, cx))
      .child(
        h_flex()
          .px(16)
          .py(12)
          .items_center()
          .justify_between()
          .border_b(1)
          .border_color(strokeColor(t))
          .child(
            div()
              .text_size(14.5)
              .font_semibold()
              .text_color(t.foreground)
              .child(card ? "Task details" : "New task"),
          )
          .child(
            action("details-close-x")
              .tab_stop(false)
              .accessibility_label("Close task details")
              .when(true, (el) => stroke(el, { ...t, border: t.popover }))
              .size(24)
              .flex()
              .items_center()
              .justify_center()
              .rounded(RADIUS.sm)
              .cursor_pointer()
              .text_color(t.dim)
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => this.closeModal(cx))
              .child("×"),
          ),
      )
          .child(
            div()
              .flex_1()
              .min_h(0)
              .child(
                v_flex()
                  .id("details-body-scroll")
                  .size_full()
                  .overflow_y_scrollbar()
                  .mode("always")
                  .track_scroll(this.detailsScroll)
                  .p(16)
                  .gap(10)
                  .child(
                    v_flex()
                      .flex_none()
                      .gap(5)
                      .child(div().text_size(11.5).font_semibold().text_color(t.muted).child("Title"))
                      .when(!locked, (el) =>
                        el.child(
                          Input.new(this.detailsTitleInput)
                            .accessibility_label("Title")
                            .h(32)
                            .px(10)
                            .items_center()
                            .rounded(RADIUS.sm)
                            .when(true, (el) => stroke(el, t, inputRing("title")))
                            .bg(t.background)
                            .text_size(13)
                            .text_color(t.foreground),
                        ),
                      )
                      .when(locked, (el) =>
                        el.child(
                          div()
                            .p(8)
                            .rounded(RADIUS.sm)
                            .bg(t.surface)
                            .when(true, (el) => stroke(el, t))
                            .text_size(13)
                            .text_color(t.foreground)
                            .child(card.title),
                        ),
                      ),
                  )
                  .child((() => {
                    const mentionView = !locked ? this.getMentionPickerView() : null;
                    const mentionSpec = mentionView ? this.buildMentionListSpec(mentionView) : null;
                    const mentionHasHighlight = mentionView?.items.some((item) => item.key === this.mentionHighlightKey);
                    const mentionContext = !mentionHasHighlight ? "KanbanMentionOpen"
                      : mentionSpec.bothColumns ? "KanbanMentionColumns" : "KanbanMentionSelected";
                    return v_flex()
                      .flex_none()
                      .gap(5)
                      .child(div().text_size(11.5).font_semibold().text_color(t.muted).child("Task details"))
                      .when(!locked, (el) =>
                        el
                          .child(
                            div()
                              .id("details-desc-box")
                              .w_full()
                              .p(9)
                              .rounded(RADIUS.sm)
                              .when(true, (el) => stroke(el, t, inputRing("description")))
                              .bg(t.background)
                              .cursor_text()
                              .when(Boolean(mentionView), (e2) =>
                                e2
                                  .key_context(mentionContext)
                                  .on_action("kanban_mention_prev", (_e, cx) => this.moveMentionHighlight(-1, cx))
                                  .on_action("kanban_mention_next", (_e, cx) => this.moveMentionHighlight(1, cx))
                                  .on_action("kanban_mention_left", (_e, cx) => this.moveMentionHighlight(-1, cx, "column"))
                                  .on_action("kanban_mention_right", (_e, cx) => this.moveMentionHighlight(1, cx, "column"))
                                  .on_action("kanban_mention_confirm", (_e, cx) => this.confirmHighlightedMention(cx))
                                  .on_action("kanban_mention_dismiss", (_e, cx) => this.dismissMentionPicker(cx)),
                              )
                              .on_mouse_down("left", () => this.detailsDescInput.focus())
                              .on_mouse_up("left", (_e, cx) => this.syncMentionFromCursor(cx))
                              .on_key_up((e, cx) => {
                                if (["up", "down", "escape", "enter", "tab"].includes(e.key)) return;
                                this.syncMentionFromCursor(cx);
                              })
                              .child(
                                Textarea.new(this.detailsDescInput)
                                  .accessibility_label("Task details")
                                  .w_full()
                                  .text_size(12.5)
                                  .text_color(t.foreground),
                              ),
                          )
                          .when(Boolean(mentionView), (e2) => e2.child(this.renderMentionPicker(mentionView, mentionSpec, t))),
                      )
                      .when(locked, (el) =>
                        el.child(
                          div()
                            .p(9)
                            .rounded(RADIUS.sm)
                            .bg(t.surface)
                            .when(true, (el) => stroke(el, t))
                            .text_size(12.5)
                            .text_color(t.muted)
                            .child(card.description || "(No details provided)"),
                        ),
                      );
                  })())
              .child(
                v_flex()
                  .flex_none()
                  .gap(5)
                  .child(div().text_size(11.5).font_semibold().text_color(t.muted).child("Space & folder"))
                  .child(
                    h_flex()
                      .gap(6)
                      .flex_wrap()
                      .children(choices("space", [
                        { id: "space-opt-auto", label: "Active space", select: () => {
                          this.draft.spaceId = "";
                          this.draft.machine = null;
                          this.mentionTrigger = null;
                          this.mentionDismissed = null;
                          this.mentionHighlightKey = null;
                          this.mentionHovered = false;
                        } },
                        ...spaceList.map((sp) => ({ id: `space-opt-${sp.id}`, label: sp.name, select: () => {
                          this.draft.spaceId = sp.id;
                          this.draft.machine = sp.machine ?? null;
                          const live = spaceLiveFolder(sp);
                          if (live) this.draft.folder = live;
                          this.mentionTrigger = null;
                          this.mentionDismissed = null;
                          this.mentionHighlightKey = null;
                          this.mentionHovered = false;
                        } })),
                      ], `space-opt-${this.draft.spaceId || "auto"}`, pill))
                      .when(!locked, (el) =>
                        el.child(
                          pill({ id: "pick-folder-btn", label: "Pick folder…" }, false)
                            .track_focus(this.choiceFocus.folder).tab_index(0).focus(ring).on_click((_e, cx) => this.pickFolderAction(cx)),
                        ),
                      ),
                  )
                  .when(Boolean(this.draft.folder), (el) =>
                    el.child(div().text_size(11).text_color(t.dim).child(`Folder: ${this.draft.folder}`)),
                  ),
              )
              .child(
                v_flex()
                  .flex_none()
                  .gap(5)
                  .child(div().text_size(11.5).font_semibold().text_color(t.muted).child("Launch mode"))
                  .child(
                    h_flex()
                      .gap(6)
                      .children(choices("launch", [["tab", "New tab in space"], ["worktree", "Isolated git worktree"]]
                        .map(([value, label]) => ({ id: `mode-${value}`, label, select: () => { this.draft.launchMode = value; } })),
                      `mode-${this.draft.launchMode}`, pill)),
                  )
                  .when(this.draft.launchMode === "worktree", (el) =>
                    el
                      .when(!locked, (e2) =>
                        e2.child(
                          Input.new(this.detailsBranchInput)
                            .accessibility_label("Worktree branch")
                            .h(30)
                            .px(9)
                            .items_center()
                            .rounded(RADIUS.sm)
                            .when(true, (el) => stroke(el, t, inputRing("branch")))
                            .bg(t.background)
                            .text_size(12)
                            .text_color(t.foreground),
                        ),
                      )
                      .when(locked && Boolean(card?.worktreeBranch), (e2) =>
                        e2.child(div().text_size(11.5).text_color(t.muted).child(`Branch: ${card.worktreeBranch}`)),
                      ),
                  ),
              )
              .child(
                v_flex()
                  .flex_none()
                  .gap(5)
                  .child(div().text_size(11.5).font_semibold().text_color(t.muted).child("Agent"))
                  .child(
                    h_flex()
                      .gap(6)
                      .flex_wrap()
                      .children(choices("agent", [
                        { id: "agent-opt-none", label: "Unassigned", select: () => {
                          this.draft.agentKey = "";
                          this.draft.agentName = "";
                          this.draft.agentArgv = [];
                          this.draft.model = "auto";
                          this.mentionTrigger = null;
                          this.mentionDismissed = null;
                          this.mentionHighlightKey = null;
                          this.mentionHovered = false;
                        } },
                        ...installedAgents.map((ag) => ({
                            id: `agent-opt-${ag.key}`, label: ag.name, select: () => {
                              const changed = this.draft.agentKey !== ag.key;
                              this.draft.agentKey = ag.key;
                              this.draft.agentName = ag.name;
                              this.draft.agentArgv = Array.isArray(ag.run) ? [...ag.run] : [];
                              const validModels = getModelsForAgent(ag.key, this.draft.machine);
                              if (changed && !validModels.some((m) => m.id === this.draft.model)) {
                                this.draft.model = "auto";
                              }
                              this.mentionTrigger = null;
                              this.mentionDismissed = null;
                              this.mentionHighlightKey = null;
                              this.mentionHovered = false;
                            },
                        })),
                      ], `agent-opt-${this.draft.agentKey || "none"}`, pill)),
                  ),
              )
              .child((() => {
                const models = getModelsForAgent(this.draft.agentKey, this.draft.machine);
                const rawQ = this.modelFilterQuery.trim();
                const tokens = rawQ ? rawQ.toLowerCase().split(/\s+/).filter(Boolean) : [];
                const filteredModels = tokens.length > 0
                  ? models.filter((m) => {
                      const hay = `${m.id} ${m.label}`.toLowerCase();
                      return tokens.every((tok) => hay.includes(tok));
                    })
                  : models;
                const exactMatch = rawQ && models.some((m) => m.id === rawQ);
                const showCustom = Boolean(rawQ && !exactMatch);

                const topTen = getQuickModels(this.draft.agentKey, models)
                  ?? models.filter((m) => m.id !== "auto").slice(0, 10);
                const selectedExtra =
                  this.draft.model &&
                  this.draft.model !== "auto" &&
                  !topTen.some((m) => m.id === this.draft.model)
                    ? [{ id: this.draft.model, label: this.draft.model }]
                    : [];
                const quickPicks = [{ id: "auto", label: "Auto" }, ...selectedExtra, ...topTen];

                return v_flex()
                  .flex_none()
                  .gap(5)
                  .child(
                    h_flex()
                      .justify_between()
                      .items_center()
                      .child(div().text_size(11.5).font_semibold().text_color(t.muted).child("Model"))
                      .when(Boolean(this.draft.model && this.draft.model !== "auto"), (el) =>
                        el.child(div().text_size(11).text_color(t.accent).child(this.draft.model)),
                      ),
                  )
                  .when(locked, (el) =>
                    el.child(
                      div()
                        .p(8)
                        .rounded(RADIUS.sm)
                        .bg(t.surface)
                        .when(true, (el) => stroke(el, t))
                        .text_size(12)
                        .text_color(t.foreground)
                        .child(card?.model || "auto"),
                    ),
                  )
                  .when(!locked, (el) =>
                    el
                      .child(
                        div().id("details-model-search").key_context("KanbanModelSearch")
                          .on_action("kanban_model_prev", (_e, cx) => this.moveModelHighlight(-1, cx))
                          .on_action("kanban_model_next", (_e, cx) => this.moveModelHighlight(1, cx))
                          .child(Input.new(this.detailsModelFilterInput)
                            .accessibility_label("Search models")
                            .h(30)
                            .px(9)
                            .items_center()
                            .rounded(RADIUS.sm)
                            .when(true, (el) => stroke(el, t, inputRing("searchModel")))
                            .bg(t.background)
                            .text_size(12)
                            .text_color(t.foreground)),
                      )
                      .when(Boolean(rawQ), (e2) => {
                        const visibleMatches = filteredModels.slice(0, 200);
                        const totalRows = visibleMatches.length + (showCustom ? 1 : 0);
                        const listH = Math.min(184, Math.max(36, totalRows * 28 + 8));
                        return e2.child(
                          div()
                            .relative()
                            .w_full()
                            .h(listH)
                            .flex_none()
                            .rounded(RADIUS.md)
                            .bg(t.surface)
                            .when(true, (el) => stroke(el, t))
                            .child(
                              v_flex()
                                .id("model-autocomplete-list")
                                .size_full()
                                .p(4)
                                .gap(2)
                                .overflow_y_scroll()
                                .track_scroll(this.modelScroll)
                                .children(
                                  visibleMatches.map((m, idx) => {
                                    const slash = m.id.indexOf("/");
                                    const prov = slash > 0 ? m.id.slice(0, slash) : "";
                                    const namePart = slash > 0 ? m.id.slice(slash + 1) : m.label;
                                    const isSelected = (this.draft.model || "auto") === m.id;
                                    const isHighlighted = idx === this.modelHighlightIndex;
                                    return h_flex()
                                      .id(`model-ac-${m.id}`)
                                      .w_full()
                                      .h(28)
                                      .flex_none()
                                      .px(8)
                                      .gap(8)
                                      .items_center()
                                      .rounded(RADIUS.sm)
                                      .cursor_pointer()
                                      .bg(isSelected || isHighlighted ? t.selected : t.surface)
                                      .hover((s) => s.bg(t.hover))
                                      .on_click((_e, cx) => {
                                        this.draft.model = m.id;
                                        this.modelFilterQuery = "";
                                        this.modelHighlightIndex = 0;
                                        this.detailsModelFilterInput.set_value("");
                                        cx.notify();
                                      })
                                      .when(Boolean(prov), (pEl) =>
                                        pEl.child(
                                          div()
                                            .px(5)
                                            .py(1)
                                            .rounded(RADIUS.sm)
                                            .bg(t.raised)
                                            .text_size(10)
                                            .text_color(t.dim)
                                            .flex_none()
                                            .child(prov),
                                        ),
                                      )
                                      .child(
                                        div()
                                          .flex_1()
                                          .min_w(0)
                                          .truncate()
                                          .text_size(11.5)
                                          .text_color(isSelected ? t.accent : t.foreground)
                                          .child(namePart),
                                      );
                                  }),
                                )
                                .when(showCustom, (cEl) =>
                                  cEl.child(
                                    h_flex()
                                      .id("model-ac-custom")
                                      .w_full()
                                      .h(28)
                                      .flex_none()
                                      .px(8)
                                      .gap(6)
                                      .items_center()
                                      .rounded(RADIUS.sm)
                                      .cursor_pointer()
                                      .bg(this.draft.model === rawQ ? t.selected : t.surface)
                                      .hover((s) => s.bg(t.hover))
                                      .on_click((_e, cx) => {
                                        this.draft.model = rawQ;
                                        this.modelFilterQuery = "";
                                        this.modelHighlightIndex = 0;
                                        this.detailsModelFilterInput.set_value("");
                                        cx.notify();
                                      })
                                      .child(div().text_size(11.5).text_color(t.accent).child(`Use custom model: ${rawQ}`)),
                                  ),
                                )
                                .when(visibleMatches.length === 0 && !showCustom, (e3) =>
                                  e3.child(div().p(8).text_size(11.5).text_color(t.dim).child("No matching models")),
                                ),
                            )
                            .child(Scrollbar.vertical("model-autocomplete-list").mode("always").absolute().inset_0()),
                        );
                      })
                      .when(!rawQ, (e2) =>
                        e2.child(
                          h_flex()
                            .gap(6)
                            .flex_wrap()
                            .children(choices("model", quickPicks.map((m) => ({ id: `model-opt-${m.id}`, label: m.label,
                              select: () => { this.draft.model = m.id; } })), `model-opt-${this.draft.model || "auto"}`, pill)),
                        ),
                      ),
                  );
              })())
              .child(
                v_flex()
                  .flex_none()
                  .gap(6)
                  .child(div().text_size(11.5).font_semibold().text_color(t.muted).child("Session mode and permissions"))
                  .children(choices("profile", [
                    ["interactive-assisted", "Starts the agent with normal interactive approvals."],
                    ["autopilot-allow-all", "Appends autonomous permission flags (--allow-all / --dangerously-skip-permissions / --full-auto)."],
                  ].map(([value, subtitle]) => ({ id: `profile-${value}`, label: SESSION_PROFILE_LABELS[value], subtitle,
                    select: () => { this.draft.sessionProfile = value; } })), `profile-${this.draft.sessionProfile}`, radioRow)),
              )
              .when(Boolean(card), (el) =>
                el.child(
                  v_flex()
                    .flex_none()
                    .gap(5)
                    .pt(6)
                    .border_t(1)
                    .border_color(strokeColor(t))
                    .child(div().text_size(11.5).font_semibold().text_color(t.muted).child("Recent activity"))
                    .when(Boolean(card.terminal), (e2) =>
                      e2.child(
                        div()
                          .text_size(11.5)
                          .text_color(t.muted)
                          .child(`Terminal: ${card.terminal} (${card.activity || "active"})${card.liveTitle ? ` · ${card.liveTitle}` : ""}`),
                      ),
                    )
                    .children(
                      (card.history ?? [])
                        .slice(-8)
                        .reverse()
                        .map((item, idx) =>
                          div()
                            .id(`hist-${idx}`)
                            .text_size(11)
                            .text_color(t.dim)
                            .child(`${fmtTime(item.at)} — ${item.message}`),
                        ),
                    ),
                ),
              )
              .when(Boolean(this.dialogError), (el) =>
                el.child(div().flex_none().text_size(12).text_color(t.blocked).child(this.dialogError)),
              ),
            ),
          )
          .child(
            h_flex()
              .px(16)
              .py(12)
              .gap(8)
              .justify_between()
              .items_center()
              .border_t(1)
              .border_color(strokeColor(t))
              .child(
                div()
                  .text_size(11)
                  .text_color(t.dim)
                  .child(locked ? "Scope & assignment are locked after starting." : "Assigning an agent does not start work."),
              )
              .child(
                h_flex()
                  .gap(8)
                  .child(
                    action("details-cancel")
                      .track_focus(this.choiceFocus.cancel)
                      .px(12)
                      .py(6)
                      .rounded(RADIUS.sm)
                      .bg(t.surface)
                      .when(true, (el) => stroke(el, t))
                      .text_size(12)
                      .text_color(t.foreground)
                      .cursor_pointer()
                      .hover((s) => s.bg(t.hover))
                      .on_click((_e, cx) => this.closeModal(cx))
                      .child(locked ? "Close" : "Cancel"),
                  )
                  .when(!locked, (el) =>
                    el.child(
                      action("details-save")
                        .track_focus(this.choiceFocus.save)
                        .px(12)
                        .py(6)
                        .rounded(RADIUS.sm)
                        .bg(t.solid)
                        .when(true, (el) => stroke(el, { ...t, border: t.solid }))
                        .focus((s) => s.border_color(strokeColor(t, "active")).bg(t.accent).text_color(t.accent_foreground))
                        .text_size(12)
                        .font_semibold()
                        .text_color(t.solid_foreground)
                        .cursor_pointer()
                        .hover((s) => s.bg(t.accent))
                        .on_click((_e, cx) => this.saveTaskModal(cx))
                        .child(card ? "Save changes" : "Create task"),
                    ),
                  ),
              ),
          );
  }

  renderBlockedModal(t, cx) {
    return v_flex()
      .id("kanban-blocked-dialog")
      .size_full()
      .bg(t.popover)
      .text_color(t.foreground)
      .child(
        h_flex()
          .px(16)
          .py(12)
          .items_center()
          .justify_between()
          .border_b(1)
          .border_color(strokeColor(t))
          .child(div().text_size(14).font_semibold().text_color(t.foreground).child("Blocked reason"))
          .child(
            div()
              .id("blocked-close-x")
              .size(24)
              .flex()
              .items_center()
              .justify_center()
              .rounded(RADIUS.sm)
              .cursor_pointer()
              .text_color(t.dim)
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click((_e, cx) => this.closeModal(cx))
              .child("×"),
          ),
      )
      .child(
        v_flex()
          .flex_1()
          .p(16)
          .gap(10)
          .child(div().text_size(12).text_color(t.muted).child("Explain what is blocking this task so it stands out on the board."))
          .child(
            Textarea.new(this.blockedReasonInput)
              .w_full()
              .h(84)
              .p(9)
              .rounded(RADIUS.sm)
              .when(true, (el) => stroke(el, t, "field"))
              .bg(t.background)
              .text_size(12.5)
              .text_color(t.foreground),
          )
          .when(Boolean(this.dialogError), (el) =>
            el.child(div().flex_none().text_size(12).text_color(t.blocked).child(this.dialogError)),
          ),
      )
      .child(
        h_flex()
          .px(16)
          .py(12)
          .gap(8)
          .justify_end()
          .border_t(1)
          .border_color(strokeColor(t))
          .child(
            div()
              .id("blocked-cancel")
              .px(12)
              .py(6)
              .rounded(RADIUS.sm)
              .bg(t.surface)
              .when(true, (el) => stroke(el, t))
              .text_size(12)
              .text_color(t.foreground)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => this.closeModal(cx))
              .child("Cancel"),
          )
          .child(
            div()
              .id("blocked-confirm")
              .px(12)
              .py(6)
              .rounded(RADIUS.sm)
              .bg(t.solid)
              .text_size(12)
              .font_semibold()
              .text_color(t.solid_foreground)
              .cursor_pointer()
              .hover((s) => s.bg(t.accent))
              .on_click((_e, cx) => this.confirmBlockedModal(cx))
              .child("Mark blocked"),
          ),
      );
  }

  render(cx) {
    const t = theme();
    if (this.modalMode === "details") return this.renderDetailsModal(t, cx);
    if (this.modalMode === "blocked") return this.renderBlockedModal(t, cx);
    this.runObservation(cx);
    const board = this.activeBoard();
    const cards = visibleBoardCards(board.cards, this.showArchived);
    const allSpaces = spaces();
    const activeSpace = allSpaces.find((s) => s.active);
    const spaceMap = new Map(allSpaces.map((s) => [s.id, s]));
    const termList = terminals();
    const termSet = new Set(termList.filter((tm) => tm.state === "live").map((tm) => tm.address));
    this.readByAddr = new Map(termList.map((tm) => [tm.address, chatReadState(tm)]));
    const catalog = this.agentCatalog(activeSpace?.machine ?? null);

    const q = this.searchQuery.trim().toLowerCase();
    const unreadCards = cards.filter((c) => this.isUnread(c, termSet));
    if (this.unreadOnly && !unreadCards.length) this.unreadOnly = false;
    const visibleCards = cards.filter((c) => {
      if (this.unreadOnly && !this.isUnread(c, termSet)) return false;
      if (this.onlyCurrentSpace && activeSpace) {
        const activeFolder = spaceLiveFolder(activeSpace);
        const matchesSpace = c.spaceId === activeSpace.id || (activeFolder && c.folder === activeFolder);
        if (!matchesSpace) return false;
      }
      if (!q) return true;
      const spName = c.spaceId ? (spaceMap.get(c.spaceId)?.name ?? "") : "";
      return matchesBoardSearch(c, q, spName);
    });

    const runningCount = cards.filter((c) => c.status === "running").length;
    const blockedCount = cards.filter((c) => c.status === "blocked").length;
    const doneCount = cards.filter((c) => c.status === "done").length;

    const statPill = (label, count, color) =>
      h_flex()
        .px(9)
        .py(4)
        .gap(6)
        .items_center()
        .rounded(RADIUS.sm)
        .bg(t.surface)
        .when(true, (el) => stroke(el, t))
        .child(div().size(7).rounded(RADIUS.sm).bg(color))
        .child(div().text_size(12).font_semibold().text_color(t.foreground).child(String(count)))
        .child(div().text_size(11.5).text_color(t.muted).child(label));

    return div()
      .id("kanban-root")
      .relative()
      .size_full()
      .on_size_change((size, cx) => {
        this.size = size;
        cx.notify();
      })
      .bg(t.canvas ?? t.background)
      .text_color(t.foreground)
      .on_click((_e, cx) => {
        if (!this.statusMenuCardId) return;
        this.statusMenuCardId = null;
        cx.notify();
      })
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.keystroke === "cmd-shift-k") {
          cx.stop_propagation();
          if (props()?.overlay) closeOverlay(props().overlay);
          else run("mod.open", { name: "herdr-plus-kanban" });
          return;
        }
        if (this.modal === "details" && this.modelFilterQuery.trim() && (e.key === "down" || e.key === "up")) {
          const models = getModelsForAgent(this.draft.agentKey, this.draft.machine);
          const tokens = this.modelFilterQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
          const matches = models
            .filter((m) => tokens.every((tok) => `${m.id} ${m.label}`.toLowerCase().includes(tok)))
            .slice(0, 60);
          if (matches.length > 0) {
            const len = matches.length;
            this.modelHighlightIndex = (this.modelHighlightIndex + (e.key === "down" ? 1 : len - 1)) % len;
            cx.stop_propagation();
            cx.notify();
            return;
          }
        }
        if (e.key === "escape") {
          if (this.modal) {
            this.closeModal(cx);
            cx.stop_propagation();
          } else if (this.statusMenuCardId) {
            this.statusMenuCardId = null;
            cx.notify();
            cx.stop_propagation();
          } else if (props()?.overlay) {
            closeOverlay(props().overlay);
            cx.stop_propagation();
          }
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        if (this.draggingCardId) {
          this.draggingCardId = null;
          this.dragOverStatus = null;
          cx.notify();
        }
      })
      .child(
        v_flex()
          .size_full()
          .p(14)
          .gap(10)
          .child(
            h_flex()
              .items_center()
              .justify_between()
              .gap(12)
              .child(
                v_flex()
                  .gap(2)
                  .child(
                    div()
                      .text_size(10.5)
                      .font_semibold()
                      .text_color(t.accent)
                      .child("YOUR WORK, YOUR AGENTS"),
                  )
                  .child(
                    h_flex()
                      .gap(10)
                      .items_baseline()
                      .child(div().text_size(18).font_semibold().text_color(t.foreground).child("Agent board"))
                      .child(
                        div()
                          .text_size(12)
                          .text_color(t.muted)
                          .child("Launch agents in tabs or isolated git worktrees and track progress."),
                      ),
                  ),
              )
              .child(
                h_flex()
                  .gap(8)
                  .items_center()
                  .child(
                    div()
                      .id("kanban-refresh-agents")
                      .px(10)
                      .py(6)
                      .rounded(RADIUS.sm)
                      .bg(t.surface)
                      .when(true, (el) => stroke(el, t))
                      .text_size(12)
                      .text_color(t.foreground)
                      .cursor_pointer()
                      .hover((s) => s.bg(t.hover))
                      .on_click((_e, cx) => this.refreshAgents(cx))
                      .child("Refresh agents"),
                  )
                  .child(
                    div()
                      .id("kanban-new-task")
                      .px(12)
                      .py(6)
                      .rounded(RADIUS.sm)
                      .bg(t.solid)
                      .text_size(12)
                      .font_semibold()
                      .text_color(t.solid_foreground)
                      .cursor_pointer()
                      .hover((s) => s.bg(t.accent))
                      .on_click((_e, cx) => this.openDetailsModal(null, "backlog", cx))
                      .child("+ New task"),
                  )
                  .when(Boolean(props()?.overlay), (el) =>
                    el.child(
                      div()
                        .id("kanban-close-overlay")
                        .size(28)
                        .flex()
                        .items_center()
                        .justify_center()
                        .rounded(RADIUS.sm)
                        .bg(t.surface)
                        .when(true, (el) => stroke(el, t))
                        .text_size(14)
                        .text_color(t.dim)
                        .cursor_pointer()
                        .hover((s) => s.bg(t.hover).text_color(t.foreground))
                        .tooltip("Close Agent board (Esc)")
                        .on_click(() => closeOverlay(props().overlay))
                        .child("×"),
                    ),
                  ),
              ),
          )
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .flex_wrap()
              .child(statPill("tasks", cards.length, t.muted))
              .child(statPill("in progress", runningCount, t.working))
              .child(statPill("blocked", blockedCount, t.blocked))
              .child(statPill("done", doneCount, t.done))
              .when(unreadCards.length > 0, (el) =>
                el.child(
                  div()
                    .id("kanban-unread-filter")
                    .px(10)
                    .py(5)
                    .rounded(RADIUS.sm)
                    .when(true, (el2) => stroke(el2, t, this.unreadOnly))
                    .bg(this.unreadOnly ? t.selected : t.surface)
                    .text_size(11.5)
                    .text_color(this.unreadOnly ? t.foreground : t.done)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover))
                    .tooltip("Show only cards with unread chat activity")
                    .on_click((_e, cx) => {
                      this.unreadOnly = !this.unreadOnly;
                      cx.notify();
                    })
                    .child(`Unread only (${unreadCards.length})`),
                ),
              )
              .when(unreadCards.length > 0, (el) =>
                el.child(
                  div()
                    .id("kanban-mark-all-read")
                    .px(10)
                    .py(5)
                    .rounded(RADIUS.sm)
                    .when(true, (el2) => stroke(el2, t))
                    .bg(t.surface)
                    .text_size(11.5)
                    .text_color(t.muted)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover))
                    .tooltip("Mark every linked chat on this board as read")
                    .on_click((_e, cx) => this.markAllRead(unreadCards, cx))
                    .child("Mark all read"),
                ),
              )
              .child(div().flex_1())
              .child(
                div()
                  .text_size(11.5)
                  .text_color(this.error ? t.blocked : t.dim)
                  .child(
                    this.error
                      ? this.error
                      : this.loading
                        ? "Loading board…"
                        : this.saving
                          ? "Saving…"
                          : `Saved · rev ${board.revision ?? 0}`,
                  ),
              ),
          )
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .child(
                h_flex()
                  .flex_1()
                  .max_w(420)
                  .h(30)
                  .px(9)
                  .gap(6)
                  .items_center()
                  .rounded(RADIUS.sm)
                  .bg(t.background)
                  .when(true, (el) => stroke(el, t, "field"))
                  .child(svg("mods/herdr-plus-kanban/icons/search.svg").size(13).flex_none().text_color(t.dim))
                  .child(Input.new(this.searchInput).flex_1().min_w(0).h_full().text_size(12).text_color(t.foreground))
                  .when(Boolean(this.searchQuery), (el) =>
                    el.child(
                      div()
                        .id("kanban-search-clear")
                        .px(4)
                        .rounded(RADIUS.sm)
                        .cursor_pointer()
                        .text_size(12)
                        .text_color(t.dim)
                        .hover((s) => s.text_color(t.foreground))
                        .on_click((_e, cx) => {
                          this.searchQuery = "";
                          this.searchInput.set_value("");
                          cx.notify();
                        })
                        .child("×"),
                      ),
                    ),
                )
              .child(
                Checkbox.new("kanban-show-archived")
                  .checked(this.showArchived)
                  .accessibility_label("Show archived cards in the board and search")
                  .tab_index(0)
                  .flex()
                  .items_center()
                  .gap(6)
                  .cursor_pointer()
                  .on_change((checked, cx) => {
                    this.showArchived = checked;
                    cx.notify();
                  })
                  .child(
                    div()
                      .size(14)
                      .flex_none()
                      .flex()
                      .items_center()
                      .justify_center()
                      .rounded(RADIUS.sm)
                      .when(true, (el) => stroke(el, t, this.showArchived))
                      .bg(this.showArchived ? t.accent : t.background)
                      .when(this.showArchived, (el) =>
                        el.child(svg("mods/herdr-plus-kanban/icons/check.svg").size(10).text_color(t.solid_foreground)),
                      ),
                  )
                  .child(
                    div()
                      .text_size(11.5)
                      .text_color(this.showArchived ? t.foreground : t.muted)
                      .tooltip("Include archived cards in the board and search")
                      .child("Show archived"),
                  ),
              )
              .child(
                div()
                  .id("kanban-space-filter")
                  .px(10)
                  .py(5)
                  .rounded(RADIUS.sm)
                  .when(true, (el) => stroke(el, t, this.onlyCurrentSpace))
                  .bg(this.onlyCurrentSpace ? t.selected : t.surface)
                  .text_size(11.5)
                  .text_color(this.onlyCurrentSpace ? t.foreground : t.muted)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .on_click((_e, cx) => {
                    this.onlyCurrentSpace = !this.onlyCurrentSpace;
                    cx.notify();
                  })
                  .child(this.onlyCurrentSpace ? "Current space" : "All spaces"),
              )
              .child(div().flex_1())
              .child(
                div()
                  .text_size(11.5)
                  .text_color(t.dim)
                  .child("Moving a card does not start or stop its agent."),
              ),
          )
          .child(
            h_flex()
              .flex_1()
              .min_h(0)
              .gap(10)
              .items_stretch()
              .children(STATUSES.map((st) => this.renderColumn(st, visibleCards, cards.length, t, catalog, spaceMap, termSet, cx))),
          ),
      )
      .when(this.modal === "details" || checking(), (el) => el.child(this.renderDetailsModal(t, cx)))
      .when(this.modal === "blocked" || checking(), (el) => el.child(this.renderBlockedModal(t, cx)));
  }
}
