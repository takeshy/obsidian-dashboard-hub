import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, FileText, Loader2, Search } from "lucide-react";
import { t } from "src/i18n";
import type { WidgetContext } from "../types";
import { listMemoFiles, searchMemoFiles, watchMemoFiles, type MemoCache } from "../memo";
import FileWidget from "./FileWidget";

const PAGE_SIZE = 20;

function baseName(path: string): string {
  return path.split("/").pop() ?? path;
}

export default function MemoListWidget({ ctx }: { ctx?: WidgetContext }) {
  const [rows, setRows] = useState<Awaited<ReturnType<typeof listMemoFiles>> | null>(null);
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<Awaited<ReturnType<typeof listMemoFiles>>[number] | null>(null);
  const [selectedMemoId, setSelectedMemoId] = useState<string>();
  const [detailConfig, setDetailConfig] = useState<Record<string, unknown> | null>(null);

  const app = ctx?.app;
  const base = ctx?.plugin.settings.baseDirectory;
  useEffect(() => {
    if (!app) return;
    const cache: MemoCache = new WeakMap();
    let revision = 0;
    const refresh = () => {
      const request = ++revision;
      void listMemoFiles(app, base, cache).then(next => {
        if (revision === request) setRows(next);
      }).catch(error => console.error("Could not load memo list", error));
    };
    const stop = watchMemoFiles(app, base, undefined, file => {
      cache.delete(file);
      refresh();
    });
    refresh();
    return () => { revision++; stop(); };
  }, [app, base]);

  const items = useMemo(() => searchMemoFiles(rows ?? [], query), [rows, query]);

  const pageCount = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount - 1);
  const pageItems = items.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);

  if (!ctx) return null;

  if (selected) {
    const config = detailConfig ?? {
      path: selected.source,
      showHeader: true,
      memoPanelOpen: true,
      memoPanelCollapsed: false,
    };
    return (
      <FileWidget
        config={config}
        initialMemoId={selectedMemoId}
        memoFile={selected.file}
        ctx={{
          ...ctx,
          onConfigChange: (next) => setDetailConfig(next as Record<string, unknown>),
        }}
      />
    );
  }

  return (
    <div className="dashboard-hub-db-memolist">
      <div className="dashboard-hub-db-memolist-search">
        <Search size={13} />
        <input
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPage(0);
          }}
          placeholder={t("memoList.filterPlaceholder")}
        />
      </div>
      <div className="dashboard-hub-db-memolist-body">
        {rows === null ? (
          <div className="dashboard-hub-db-widget-empty"><Loader2 size={16} /></div>
        ) : pageItems.length === 0 ? (
          <div className="dashboard-hub-db-widget-empty">{t("memoList.empty")}</div>
        ) : (
          pageItems.map(({ row, memoId, preview }) => {
            const latest = row.memos[row.memos.length - 1];
            return (
              <button
                key={JSON.stringify([row.file.path, memoId])}
                type="button"
                className="dashboard-hub-db-memolist-row"
                title={row.source}
                onClick={() => {
                  setSelected(row);
                  setSelectedMemoId(memoId);
                  setDetailConfig({
                    path: row.source,
                    showHeader: true,
                    memoPanelOpen: true,
                    memoPanelCollapsed: false,
                  });
                  ctx.requestMaximize?.(() => {
                    setSelected(null);
                    setDetailConfig(null);
                  });
                }}
              >
                <FileText size={14} />
                <span className="dashboard-hub-db-memolist-text">
                  <strong>{baseName(row.source)}</strong>
                  <small>{row.source}</small>
                  {preview ? <em>{preview}</em> : latest && <em>{row.memos.length} {t("memo.countUnit")} - {latest.text}</em>}
                </span>
                <time>{new Date(row.file.stat.mtime).toLocaleDateString()}</time>
              </button>
            );
          })
        )}
      </div>
      {items.length > PAGE_SIZE && (
        <div className="dashboard-hub-db-memolist-pager">
          <button type="button" className="dashboard-hub-db-iconbtn" disabled={currentPage <= 0} onClick={() => setPage((v) => Math.max(0, v - 1))}>
            <ChevronLeft size={14} />
          </button>
          <span>{currentPage + 1} / {pageCount}</span>
          <button type="button" className="dashboard-hub-db-iconbtn" disabled={currentPage >= pageCount - 1} onClick={() => setPage((v) => Math.min(pageCount - 1, v + 1))}>
            <ChevronRight size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
