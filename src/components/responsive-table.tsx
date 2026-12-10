import * as React from "react";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ChevronLeft, ChevronRight, Search } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Wraps a wide desktop table + a mobile-card fallback under one roof so the
 * eight table pages in the panel don't each re-implement the same
 * `md:hidden`/`hidden md:block` split with slightly different padding.
 *
 * Desktop path (md:+) renders `children` exactly as passed. The wrapper adds
 * `overflow-x-auto` and a subtle trailing fade so overflow is at least
 * reachable when a table stubbornly doesn't fit — no density regression.
 *
 * Mobile path (< md) renders `mobileCards` — a caller-supplied node, usually a
 * list of `<MobileRow />` cards. When `mobileCards` is omitted the wrapper is
 * a pure overflow-fade stopgap.
 *
 * ---
 * Data-driven mode: pass `columns` + `rows` (and this component owns
 * rendering, pagination, windowing, search and keyboard navigation) instead
 * of hand-rolling `<table>` markup. This mode is entirely opt-in — existing
 * callers that only pass `children`/`mobileCards` are unaffected.
 */

export interface ResponsiveTableColumn<T> {
  key: string;
  header: React.ReactNode;
  cell: (row: T, index: number) => React.ReactNode;
  /** Applied to both <th> and <td> for this column. */
  className?: string;
  headerClassName?: string;
  /** Hide this column below `md` (data still reachable via mobile cards). */
  hideOnMobile?: boolean;
}

export interface ResponsiveTablePaginationOptions {
  pageSize?: number;
  pageSizeOptions?: number[];
}

export interface ResponsiveTableProps<T = Record<string, unknown>> {
  children?: React.ReactNode;
  mobileCards?: React.ReactNode;
  /** Rendered on mobile when `mobileCards` is an empty array or null. */
  empty?: React.ReactNode;
  className?: string;

  /* -------------------- data-driven (generic table) mode -------------------- */
  /** Column definitions. Providing this + `rows` switches to the built-in
   * data table renderer (pagination, windowing, search, keyboard nav). */
  columns?: ResponsiveTableColumn<T>[];
  rows?: T[];
  getRowKey?: (row: T, index: number) => string;
  /** Custom mobile card renderer for data-driven mode; falls back to a
   * generic card built from `columns` when omitted. */
  renderMobileRow?: (row: T, index: number) => React.ReactNode;
  onRowClick?: (row: T, index: number) => void;
  /** Rendered when `rows` is empty (data-driven mode). */
  emptyState?: React.ReactNode;

  /** Sticky table header while the body scrolls. */
  stickyHeader?: boolean;
  /** Cap the scrollable body height (enables sticky header + windowing). */
  maxHeight?: number | string;

  /** Client-side pagination. `true` uses defaults (25/page). */
  pagination?: boolean | ResponsiveTablePaginationOptions;

  /** Row-count threshold above which windowing (virtualization) kicks in.
   * Ignored when pagination is active, since pages already cap row count. */
  windowThreshold?: number;
  /** Estimated row height in px, used by the windowing calculation. */
  rowHeight?: number;

  /** Optional built-in search box (controlled or uncontrolled). */
  searchable?: boolean;
  searchValue?: string;
  onSearchChange?: (value: string) => void;
  searchPlaceholder?: string;

  /** Extra filter controls rendered alongside the search box. */
  toolbar?: React.ReactNode;
}

export function ResponsiveTable<T = Record<string, unknown>>({
  children,
  mobileCards,
  empty,
  className,
  columns,
  rows,
  getRowKey,
  renderMobileRow,
  onRowClick,
  emptyState,
  stickyHeader,
  maxHeight,
  pagination,
  windowThreshold = 200,
  rowHeight = 44,
  searchable,
  searchValue,
  onSearchChange,
  searchPlaceholder = "Search…",
  toolbar,
}: ResponsiveTableProps<T>) {
  const isDataDriven = !!columns && !!rows;

  if (isDataDriven) {
    return (
      <DataDrivenTable
        columns={columns!}
        rows={rows!}
        getRowKey={getRowKey}
        renderMobileRow={renderMobileRow}
        onRowClick={onRowClick}
        emptyState={emptyState}
        stickyHeader={stickyHeader}
        maxHeight={maxHeight}
        pagination={pagination}
        windowThreshold={windowThreshold}
        rowHeight={rowHeight}
        searchable={searchable}
        searchValue={searchValue}
        onSearchChange={onSearchChange}
        searchPlaceholder={searchPlaceholder}
        toolbar={toolbar}
        className={className}
      />
    );
  }

  const hasCards =
    mobileCards !== undefined &&
    mobileCards !== null &&
    !(Array.isArray(mobileCards) && mobileCards.length === 0);

  return (
    <div className={cn("w-full", className)}>
      {/* Mobile card list — carries the same data, tuned for narrow widths. */}
      {mobileCards !== undefined && (
        <div className="md:hidden">
          {hasCards ? (
            <div className="space-y-2">{mobileCards}</div>
          ) : (
            empty ?? null
          )}
        </div>
      )}

      {/* Desktop table — unchanged density, plus a right-edge fade as an
          affordance when horizontal overflow would otherwise be silent. */}
      <div
        className={cn(
          "relative",
          mobileCards !== undefined ? "hidden md:block" : "",
        )}
      >
        <div className="overflow-x-auto">{children}</div>
        <div
          aria-hidden
          className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-r from-transparent to-background"
        />
      </div>
    </div>
  );
}

/* ============================ data-driven table ============================ */

function DataDrivenTable<T>({
  columns,
  rows,
  getRowKey,
  renderMobileRow,
  onRowClick,
  emptyState,
  stickyHeader,
  maxHeight,
  pagination,
  windowThreshold,
  rowHeight,
  searchable,
  searchValue,
  onSearchChange,
  searchPlaceholder,
  toolbar,
  className,
}: Required<
  Pick<
    ResponsiveTableProps<T>,
    "columns" | "rows" | "windowThreshold" | "rowHeight" | "searchPlaceholder"
  >
> &
  Omit<
    ResponsiveTableProps<T>,
    "columns" | "rows" | "windowThreshold" | "rowHeight" | "searchPlaceholder" | "children" | "mobileCards" | "empty"
  >) {
  const paginationOpts: ResponsiveTablePaginationOptions | null =
    pagination === true ? {} : pagination || null;

  const [internalSearch, setInternalSearch] = React.useState("");
  const search = searchValue !== undefined ? searchValue : internalSearch;
  const setSearch = onSearchChange ?? setInternalSearch;

  const [page, setPage] = React.useState(1);
  const [pageSize, setPageSize] = React.useState(paginationOpts?.pageSize ?? 25);
  const pageSizeOptions = paginationOpts?.pageSizeOptions ?? [10, 25, 50, 100];

  React.useEffect(() => {
    setPage(1);
  }, [rows, search]);

  const total = rows.length;
  const pageCount = paginationOpts ? Math.max(1, Math.ceil(total / pageSize)) : 1;
  const clampedPage = Math.min(page, pageCount);

  const pageRows = paginationOpts
    ? rows.slice((clampedPage - 1) * pageSize, (clampedPage - 1) * pageSize + pageSize)
    : rows;

  const keyFor = (row: T, i: number) =>
    getRowKey ? getRowKey(row, i) : String((row as Record<string, unknown>)?.id ?? i);

  /* ------------------------------ windowing ------------------------------ */
  const shouldWindow = !paginationOpts && pageRows.length > windowThreshold;
  const scrollRef = React.useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = React.useState(0);
  const viewportHeight = typeof maxHeight === "number" ? maxHeight : 480;
  const overscan = 8;

  const windowStart = shouldWindow
    ? Math.max(0, Math.floor(scrollTop / rowHeight) - overscan)
    : 0;
  const visibleCount = shouldWindow
    ? Math.ceil(viewportHeight / rowHeight) + overscan * 2
    : pageRows.length;
  const windowEnd = shouldWindow
    ? Math.min(pageRows.length, windowStart + visibleCount)
    : pageRows.length;

  const visibleRows = shouldWindow ? pageRows.slice(windowStart, windowEnd) : pageRows;
  const topPad = shouldWindow ? windowStart * rowHeight : 0;
  const bottomPad = shouldWindow ? (pageRows.length - windowEnd) * rowHeight : 0;

  /* --------------------------- keyboard navigation --------------------------- */
  const rowRefs = React.useRef<Array<HTMLTableRowElement | null>>([]);
  const [focusIndex, setFocusIndex] = React.useState<number>(-1);

  function handleRowKeyDown(e: React.KeyboardEvent<HTMLTableRowElement>, localIndex: number) {
    const globalIndex = (shouldWindow ? windowStart : 0) + localIndex;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      const next = Math.min(pageRows.length - 1, globalIndex + 1);
      setFocusIndex(next);
      requestAnimationFrame(() => rowRefs.current[next - (shouldWindow ? windowStart : 0)]?.focus());
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      const prev = Math.max(0, globalIndex - 1);
      setFocusIndex(prev);
      requestAnimationFrame(() => rowRefs.current[prev - (shouldWindow ? windowStart : 0)]?.focus());
    } else if (e.key === "Enter" && onRowClick) {
      onRowClick(pageRows[globalIndex], globalIndex);
    }
  }

  const visibleColumns = columns;

  return (
    <div className={cn("w-full space-y-3", className)}>
      {(searchable || toolbar) && (
        <div className="flex flex-wrap items-center gap-2">
          {searchable && (
            <div className="relative min-w-0 flex-1 sm:max-w-xs">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                className="h-9 pl-8"
                placeholder={searchPlaceholder}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Search table"
              />
            </div>
          )}
          {toolbar}
        </div>
      )}

      {total === 0 ? (
        emptyState ?? (
          <div className="py-10 text-center text-sm text-muted-foreground">No records found.</div>
        )
      ) : (
        <>
          {/* Mobile cards */}
          <div className="space-y-2 md:hidden">
            {pageRows.map((row, i) =>
              renderMobileRow ? (
                <React.Fragment key={keyFor(row, i)}>{renderMobileRow(row, i)}</React.Fragment>
              ) : (
                <Card
                  key={keyFor(row, i)}
                  onClick={onRowClick ? () => onRowClick(row, i) : undefined}
                  className={cn("p-3", onRowClick && "cursor-pointer transition-colors hover:bg-muted/30")}
                >
                  <div className="space-y-1.5">
                    {visibleColumns.map((c) => (
                      <div key={c.key} className="flex items-center justify-between gap-3 text-xs">
                        <span className="shrink-0 text-muted-foreground">{c.header}</span>
                        <span className="min-w-0 truncate text-right">{c.cell(row, i)}</span>
                      </div>
                    ))}
                  </div>
                </Card>
              ),
            )}
          </div>

          {/* Desktop table */}
          <Card className="hidden overflow-hidden border-border/60 bg-card/70 backdrop-blur md:block">
            <div
              ref={scrollRef}
              onScroll={(e) => shouldWindow && setScrollTop(e.currentTarget.scrollTop)}
              className="overflow-auto"
              style={maxHeight ? { maxHeight } : undefined}
            >
              <table className="w-full caption-bottom text-sm" role="table">
                <thead
                  className={cn(
                    "[&_tr]:border-b [&_tr]:border-border/60 [&_th]:bg-muted/25 [&_th]:backdrop-blur-md",
                    stickyHeader && "sticky top-0 z-10",
                  )}
                >
                  <tr>
                    {visibleColumns.map((c) => (
                      <th
                        key={c.key}
                        className={cn(
                          "h-11 px-3 text-left align-middle text-xs font-medium text-muted-foreground/80",
                          c.hideOnMobile && "hidden md:table-cell",
                          c.headerClassName,
                          c.className,
                        )}
                      >
                        {c.header}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {topPad > 0 && (
                    <tr aria-hidden style={{ height: topPad }}>
                      <td colSpan={visibleColumns.length} />
                    </tr>
                  )}
                  {visibleRows.map((row, localIndex) => {
                    const globalIndex = (shouldWindow ? windowStart : 0) + localIndex;
                    return (
                      <tr
                        key={keyFor(row, globalIndex)}
                        ref={(el) => { rowRefs.current[localIndex] = el; }}
                        role="row"
                        tabIndex={0}
                        onClick={onRowClick ? () => onRowClick(row, globalIndex) : undefined}
                        onKeyDown={(e) => handleRowKeyDown(e, localIndex)}
                        onFocus={() => setFocusIndex(globalIndex)}
                        className={cn(
                          "border-b border-border/40 outline-none transition-colors duration-150 hover:bg-primary/[0.04] focus-visible:bg-primary/10 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary/50",
                          onRowClick && "cursor-pointer",
                        )}
                      >
                        {visibleColumns.map((c) => (
                          <td
                            key={c.key}
                            className={cn(
                              "p-3 align-middle",
                              c.hideOnMobile && "hidden md:table-cell",
                              c.className,
                            )}
                          >
                            {c.cell(row, globalIndex)}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                  {bottomPad > 0 && (
                    <tr aria-hidden style={{ height: bottomPad }}>
                      <td colSpan={visibleColumns.length} />
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </Card>

          {paginationOpts && (
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
              <div className="flex min-w-0 items-center gap-2">
                <span className="shrink-0">Rows per page</span>
                <Select
                  value={String(pageSize)}
                  onValueChange={(v) => {
                    setPageSize(Number(v));
                    setPage(1);
                  }}
                >
                  <SelectTrigger className="h-8 w-[72px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {pageSizeOptions.map((n) => (
                      <SelectItem key={n} value={String(n)}>
                        {n}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <span className="hidden shrink-0 sm:inline">
                  {(clampedPage - 1) * pageSize + 1}–{Math.min(clampedPage * pageSize, total)} of {total}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  size="icon"
                  variant="outline"
                  className="h-8 w-8"
                  disabled={clampedPage <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  aria-label="Previous page"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                </Button>
                <span className="mono px-1 tabular-nums">
                  {clampedPage} / {pageCount}
                </span>
                <Button
                  size="icon"
                  variant="outline"
                  className="h-8 w-8"
                  disabled={clampedPage >= pageCount}
                  onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
                  aria-label="Next page"
                >
                  <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/**
 * The one card silhouette every mobile fallback uses. Two-row layout:
 *   title  ······································  right
 *   subtitle (muted) ······························  meta (muted)
 *   [footer / actions] (optional)
 */
export function MobileRow({
  title,
  subtitle,
  right,
  meta,
  footer,
  onClick,
  className,
}: {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  right?: React.ReactNode;
  meta?: React.ReactNode;
  footer?: React.ReactNode;
  onClick?: () => void;
  className?: string;
}) {
  const clickable = typeof onClick === "function";
  return (
    <Card
      onClick={onClick}
      className={cn(
        "p-3",
        clickable && "cursor-pointer transition-colors hover:bg-muted/30",
        className,
      )}
    >
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3">
        <div className="min-w-0">
          <div className="mono min-w-0 truncate text-xs font-semibold">
            {title}
          </div>
          {subtitle !== undefined && subtitle !== null && (
            <div className="mono mt-0.5 truncate text-xs text-muted-foreground">
              {subtitle}
            </div>
          )}
        </div>
        {(right !== undefined || meta !== undefined) && (
          <div className="flex shrink-0 flex-col items-end gap-0.5 text-right">
            {right !== undefined && right !== null && (
              <div className="mono text-xs font-semibold tabular-nums">
                {right}
              </div>
            )}
            {meta !== undefined && meta !== null && (
              <div className="mono text-xs text-muted-foreground">{meta}</div>
            )}
          </div>
        )}
      </div>
      {footer !== undefined && footer !== null && (
        <div className="mt-2 border-t border-border/50 pt-2">{footer}</div>
      )}
    </Card>
  );
}
