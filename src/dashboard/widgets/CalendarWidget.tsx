import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CalendarDays, CalendarPlus, ChevronLeft, ChevronRight, Clock3, MessageCircle, Plus, X } from "lucide-react";
import { Notice, Platform, TFile } from "obsidian";
import { getLocale, t } from "src/i18n";
import type { WidgetContext } from "../types";
import { DASHBOARD_FOLDER } from "../types";
import { ensureVaultFolder } from "../dashboardFile";
import { appendTimelineEntry, moveCalendarEvent } from "../timelineEvents";
import { appendPost, type TimelinePost } from "../timelineThreads";
import { useTimelineDays } from "../timelineDays";
import ObsidianMarkdown from "./ObsidianMarkdown";
import { TimelineLinkPreviewModal } from "./TimelineLinkPreviewModal";

interface CalendarConfig {
  timelineName?: string;
}

type CalendarPost = Pick<TimelinePost, "id" | "createdAt" | "content" | "sourcePath"> & { eventDate: string };

const EVENT_MARKER_RE = /<!--\s*calendar-event:\s*(\d{4}-\d{2}-\d{2})\s*-->/i;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function dateKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function sanitizeName(value: string): string {
  return value.trim().replace(/\.md$/i, "").replace(/[\\/:*?"<>|#[\]\n\r\t]+/g, "-")
    .replace(/\s+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "Timeline";
}

function groupByDay(entries: TimelinePost[][]) {
  const posts = new Map<string, CalendarPost[]>();
  const events = new Map<string, CalendarPost[]>();
  for (const day of entries) {
    for (const { id, createdAt, content, deleted, sourcePath } of day) {
      if (deleted) continue;
      const eventDate = content.match(EVENT_MARKER_RE)?.[1] ?? "";
      const key = eventDate || dateKey(new Date(createdAt));
      const index = eventDate ? events : posts;
      const group = index.get(key) ?? [];
      group.push({ id, createdAt, content, eventDate, sourcePath });
      index.set(key, group);
    }
  }
  for (const group of [...posts.values(), ...events.values()]) {
    group.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  return { posts, events };
}

function eventBlock(date: string, time: string, content: string): string {
  const now = new Date();
  const id = `calendar-event-${now.getTime().toString(36)}`;
  const title = `${t("dashboard.calendarEvent")} · ${date}${time ? ` ${time}` : ""}`;
  const callout = content.trim().split(/\r?\n/).map((line) => `> ${line}`).join("\n");
  return `${now.toISOString()}\nid: ${id}\n\n<!-- calendar-event: ${date} -->\n> [!calendar] ${title}\n${callout}`;
}

function calendarLocale(): string {
  try {
    return Intl.getCanonicalLocales(document.documentElement.lang || navigator.language)[0];
  } catch {
    // Some Linux hosts report POSIX language tags such as en-US@posix.
    return getLocale();
  }
}

function sameMonth(date: Date, month: Date): boolean {
  return date.getFullYear() === month.getFullYear() && date.getMonth() === month.getMonth();
}

export default function CalendarWidget({ config: rawConfig, ctx }: { config?: unknown; ctx?: WidgetContext }) {
  const config = (rawConfig ?? {}) as CalendarConfig;
  const timelineName = sanitizeName(config.timelineName ?? "Timeline");
  const timelineRoot = `${ctx?.plugin.settings.baseDirectory ?? DASHBOARD_FOLDER}/Timeline`;
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1));
  const [selected, setSelected] = useState(() => dateKey(new Date()));
  const timelineDays = useTimelineDays(ctx?.app.vault, `${timelineRoot}/${timelineName}`);
  const [index, setIndex] = useState<{ days: typeof timelineDays; data: ReturnType<typeof groupByDay> | null }>();
  const [attempt, setAttempt] = useState(0);
  const current = index?.days === timelineDays ? index.data : undefined;
  const calendar = current ?? groupByDay([]);
  const events = calendar.events.get(selected) ?? [];
  const timelinePosts = calendar.posts.get(selected) ?? [];
  const [drafts, setDrafts] = useState<Record<string, { text: string; time: string; hidden?: boolean }>>({});
  const draftKey = `${timelineRoot}/${timelineName}/${selected}`;
  const draft = drafts[draftKey];
  const showEventForm = Boolean(draft && !draft.hidden);
  const eventText = draft?.text ?? "";
  const eventTime = draft?.time ?? "";
  const editDraft = (patch: { text?: string; time?: string; hidden?: boolean }) => {
    setDrafts(previous => ({ ...previous, [draftKey]: { ...(previous[draftKey] ?? { text: "", time: "" }), ...patch } }));
  };
  const discardDraft = () => {
    setDrafts(previous => {
      const next = { ...previous };
      delete next[draftKey];
      return next;
    });
  };
  const [savingEvent, setSavingEvent] = useState(false);
  const [detailOpen, setDetailOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const modalBackdropRef = useRef<HTMLDivElement>(null);
  const keepFormFocusProps = {
    onPointerDown: (event: React.PointerEvent) => event.preventDefault(),
  };

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const entries: TimelinePost[][] = [];
      for (let i = 0; i < timelineDays.length; i += 8) {
        if (cancelled) return;
        entries.push(...await Promise.all(timelineDays.slice(i, i + 8).map(day => day.read())));
      }
      if (!cancelled) setIndex({ days: timelineDays, data: groupByDay(entries) });
    };
    void load().catch(error => {
      if (cancelled) return;
      setIndex({ days: timelineDays, data: null });
      console.error("Calendar: failed to load Timeline", error);
    });
    return () => { cancelled = true; };
  }, [timelineDays, attempt]);

  const days = useMemo(() => {
    const first = new Date(month.getFullYear(), month.getMonth(), 1);
    const start = new Date(first);
    start.setDate(1 - first.getDay());
    return Array.from({ length: 42 }, (_, index) => {
      const day = new Date(start);
      day.setDate(start.getDate() + index);
      return day;
    });
  }, [month]);

  const today = dateKey(new Date());
  const locale = calendarLocale();
  const monthLabel = new Intl.DateTimeFormat(locale, { year: "numeric", month: "long" }).format(month);
  const selectedLabel = new Intl.DateTimeFormat(locale, { year: "numeric", month: "long", day: "numeric", weekday: "short" })
    .format(new Date(`${selected}T00:00:00`));
  const weekdays = Array.from({ length: 7 }, (_, day) => new Intl.DateTimeFormat(locale, { weekday: "short" }).format(new Date(2024, 0, 7 + day)));

  const selectDay = (day: Date) => {
    setSelected(dateKey(day));
    setDetailOpen(true);
    if (!sameMonth(day, month)) setMonth(new Date(day.getFullYear(), day.getMonth(), 1));
  };
  useEffect(() => {
    if (!detailOpen) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setDetailOpen(false); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [detailOpen]);
  useEffect(() => {
    if (!Platform.isMobile || !detailOpen || !showEventForm) return;
    const backdrop = modalBackdropRef.current;
    if (!backdrop) return;
    const win = backdrop.ownerDocument.defaultView ?? window;
    const viewport = win.visualViewport;

    const updateKeyboardInset = () => {
      const inset = viewport
        ? Math.max(0, win.innerHeight - viewport.height - viewport.offsetTop)
        : 0;
      backdrop.style.setProperty("--dashboard-hub-db-calendar-keyboard-inset", `${inset}px`);
    };

    updateKeyboardInset();
    viewport?.addEventListener("resize", updateKeyboardInset);
    viewport?.addEventListener("scroll", updateKeyboardInset);
    win.addEventListener("resize", updateKeyboardInset);
    return () => {
      viewport?.removeEventListener("resize", updateKeyboardInset);
      viewport?.removeEventListener("scroll", updateKeyboardInset);
      win.removeEventListener("resize", updateKeyboardInset);
      backdrop.style.removeProperty("--dashboard-hub-db-calendar-keyboard-inset");
    };
  }, [detailOpen, showEventForm]);
  const goToday = () => {
    const now = new Date();
    setMonth(new Date(now.getFullYear(), now.getMonth(), 1));
    setSelected(dateKey(now));
  };
  const saveEvent = async () => {
    if (!ctx || !eventText.trim() || savingEvent) return;
    setSavingEvent(true);
    try {
      const dir = `${timelineRoot}/${timelineName}`;
      await ensureVaultFolder(ctx.app.vault, dir);
      const path = `${dir}/${selected}.md`;
      const existing = ctx.app.vault.getAbstractFileByPath(path);
      const block = eventBlock(selected, eventTime, eventText);
      if (existing instanceof TFile) {
        await ctx.app.vault.process(existing, current => appendPost(current, block));
      } else {
        await ctx.app.vault.create(path, `${block}\n`);
      }
      discardDraft();
      new Notice(t("dashboard.calendarEventSaved"));
    } catch (error) {
      console.error("Calendar: failed to save event", error);
      new Notice(t("dashboard.calendarEventSaveError"));
    } finally {
      setSavingEvent(false);
    }
  };
  const changeEventDate = async (post: CalendarPost, nextDate: string) => {
    if (!ctx || !nextDate || nextDate === post.eventDate) return;
    try {
      if (await moveCalendarEvent(ctx.app.vault, timelineName, post.id, nextDate, ctx.plugin.settings.baseDirectory, post.sourcePath)) {
        try {
          const summary = post.content.replace(EVENT_MARKER_RE, "").trim();
          await appendTimelineEntry(
            ctx.app.vault,
            ctx.plugin.settings.activityTimelineName,
            `> [!calendar] Calendar event rescheduled\n> \`${post.eventDate}\` → \`${nextDate}\`${summary ? `\n\n${summary}` : ""}`,
            new Date(),
            ctx.plugin.settings.baseDirectory,
          );
        } catch (error) {
          console.error("Calendar: failed to record Timeline activity", error);
        }
        new Notice(t("dashboard.calendarEventDateChanged"));
      } else new Notice(t("dashboard.calendarEventSaveError"));
    } catch (error) {
      console.error("Calendar: failed to move event", error);
      new Notice(t("dashboard.calendarEventSaveError"));
    }
  };
  const openInternalLink = (target: string) => {
    if (!ctx) return;
    setDetailOpen(false);
    new TimelineLinkPreviewModal(ctx.app, target, `${timelineRoot}/${timelineName}/${selected}.md`).open();
  };
  // When Calendar is inside ToolLauncherModal, keep the detail portal inside
  // that Obsidian modal. Portaling to document.body puts the textarea outside
  // Obsidian's focus trap, which immediately steals focus back on every click.
  const portalTarget = rootRef.current?.closest(".modal") ?? rootRef.current?.ownerDocument.body ?? document.body;

  const failure = current === null && (
    <div role="alert" className="dashboard-hub-db-widget-empty">
      {t("dashboard.calendarLoadError")}
      <button type="button" onClick={() => { setIndex(undefined); setAttempt(value => value + 1); }}>
        {t("dashboard.calendarRetry")}
      </button>
    </div>
  );

  return <div ref={rootRef} className="dashboard-hub-db-calendar">
    {!detailOpen && failure}
    <div className="dashboard-hub-db-calendar-heading">
      <div className="dashboard-hub-db-calendar-title"><CalendarDays size={17} /><span>{monthLabel}</span></div>
      <button type="button" className="dashboard-hub-db-calendar-today" onClick={goToday}>{t("dashboard.calendarToday")}</button>
    </div>
    <div className="dashboard-hub-db-calendar-nav">
      <button type="button" aria-label={t("dashboard.calendarPreviousMonth")} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}><ChevronLeft size={17} /></button>
      <div className="dashboard-hub-db-calendar-legend"><span><i className="is-event" />{t("dashboard.calendarEvents")}</span><span><i className="is-post" />Timeline</span></div>
      <button type="button" aria-label={t("dashboard.calendarNextMonth")} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}><ChevronRight size={17} /></button>
    </div>
    <div className="dashboard-hub-db-calendar-grid">
      {weekdays.map((label, index) => <div className={`dashboard-hub-db-calendar-weekday is-${index}`} key={label}>{label}</div>)}
      {days.map((day, index) => {
        const key = dateKey(day);
        return <button type="button" key={key} className={`dashboard-hub-db-calendar-day is-${index % 7}${sameMonth(day, month) ? "" : " is-outside"}${key === today ? " is-today" : ""}${key === selected ? " is-selected" : ""}`} onClick={() => selectDay(day)}>
          <span>{day.getDate()}</span>
          <span className="dashboard-hub-db-calendar-dots">{calendar.events.has(key) && <i className="is-event" />}{calendar.posts.has(key) && <i className="is-post" />}</span>
        </button>;
      })}
    </div>
    {detailOpen && createPortal(<div ref={modalBackdropRef} className={`dashboard-hub-db-calendar-modal-backdrop${showEventForm ? " is-event-form-open" : ""}`} onMouseDown={() => setDetailOpen(false)}>
      <div className="dashboard-hub-db-calendar-modal" role="dialog" aria-modal="true" onMouseDown={(event) => event.stopPropagation()}>
        <button type="button" className="dashboard-hub-db-calendar-modal-close" aria-label={t("common.close")} onClick={() => setDetailOpen(false)}><X size={18} /></button>
        <div className="dashboard-hub-db-calendar-detail">
          {failure}
      <div className="dashboard-hub-db-calendar-detail-heading"><h4>{selectedLabel}</h4><div><span>{events.length + timelinePosts.length}</span><button type="button" title={t("dashboard.calendarAddEvent")} disabled={savingEvent} onClick={() => editDraft({ hidden: showEventForm })}>{showEventForm ? <X size={15} /> : <Plus size={15} />}{t("dashboard.calendarAddEvent")}</button></div></div>
      {showEventForm && <form className="dashboard-hub-db-calendar-event-form" onSubmit={(event) => { event.preventDefault(); void saveEvent(); }}>
        <div className="dashboard-hub-db-calendar-event-form-title"><span><CalendarPlus size={16} />{t("dashboard.calendarEventFormTitle")}</span><strong>{selected}</strong></div>
        <label className="dashboard-hub-db-calendar-event-time-field"><span>{t("dashboard.calendarEventTimeOptional")}</span><input type="time" disabled={savingEvent} value={eventTime} onChange={(event) => editDraft({ time: event.target.value })} /></label>
        <label className="dashboard-hub-db-calendar-event-content-field"><span>{t("dashboard.calendarEventContent")}</span><textarea disabled={savingEvent} value={eventText} onChange={(event) => editDraft({ text: event.target.value })} placeholder={t("dashboard.calendarEventPlaceholder")} autoFocus /></label>
        <div className="dashboard-hub-db-calendar-event-form-actions"><button type="button" {...keepFormFocusProps} disabled={savingEvent} onClick={discardDraft}>{t("dashboard.cancel")}</button><button type="submit" className="mod-cta" {...keepFormFocusProps} disabled={!eventText.trim() || savingEvent}>{savingEvent ? t("dashboard.calendarEventSaving") : t("dashboard.calendarEventSave")}</button></div>
      </form>}
      {events.length > 0 && ctx && <section className="dashboard-hub-db-calendar-events"><h5><Clock3 size={14} />{t("dashboard.calendarEvents")} <span>{events.length}</span></h5>{events.map((event) => <article key={event.id}><div className="dashboard-hub-db-calendar-event-date"><span>{t("dashboard.calendarEventDate")}</span><input type="date" value={event.eventDate} onChange={(change) => void changeEventDate(event, change.target.value)} /></div><ObsidianMarkdown app={ctx.app} markdown={event.content} sourcePath={`${timelineRoot}/${timelineName}/${selected}.md`} onInternalLinkClick={openInternalLink} /></article>)}</section>}
      {current && events.length === 0 && timelinePosts.length === 0 && !showEventForm ? <div className="dashboard-hub-db-widget-empty">{t("dashboard.calendarEmpty")}</div> : <>
        {timelinePosts.length > 0 && ctx && <section><h5><MessageCircle size={14} />{t("dashboard.calendarTimeline")} <span>{timelinePosts.length}</span></h5>{timelinePosts.map((post) => <article key={post.id}><ObsidianMarkdown app={ctx.app} markdown={post.content} sourcePath={`${timelineRoot}/${timelineName}/${selected}.md`} onInternalLinkClick={openInternalLink} /></article>)}</section>}
      </>}
        </div>
      </div>
    </div>, portalTarget)}
  </div>;
}
