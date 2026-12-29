import { useTranslation } from "@/lib/use-translation";
import {
  copyText,
  downloadXlsx,
  exportCsvFile,
  safeFilename,
  toMarkdownTable,
  toTsv,
  type ExportColumn,
  type ExportRow,
} from "@/lib/export";
import { ClipboardCopy, Download, FileSpreadsheet, FileText, Table2 } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

export type ExportMenuProps = {
  filename: string;
  sheetName?: string;
  rows: ExportRow[];
  columns?: ExportColumn[];
  /** Optional extra CSV-formatted payloads for API-driven exports. */
  disabled?: boolean;
  className?: string;
  label?: string;
  iconOnly?: boolean;
};

/** Shared directory export center: CSV, XLSX, Markdown and copyable table. */
export function ExportMenu({
  filename,
  sheetName,
  rows,
  columns,
  disabled,
  className,
  label,
  iconOnly,
}: ExportMenuProps) {
  const { t } = useTranslation();
  const empty = !rows.length || disabled;
  const count = rows.length;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={className ?? "h-8 gap-1.5"}
          disabled={disabled}
          aria-label={iconOnly ? (label ?? t("Export")) : undefined}
          title={iconOnly ? (label ?? t("Export")) : undefined}
        >
          <Download className="h-3.5 w-3.5" />
          {!iconOnly && <span>{label ?? t("Export")}</span>}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuItem
          disabled={empty}
          onSelect={() => {
            try {
              exportCsvFile(filename, rows, columns);
              toast.success(`Exported ${count} row${count === 1 ? "" : "s"} as CSV`, { important: true });
            } catch (e) {
              toast.error(e instanceof Error ? e.message : "CSV export failed");
            }
          }}
        >
          <FileText /> {t("Export CSV")}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={empty}
          onSelect={() => {
            void downloadXlsx(filename, sheetName ?? "Export", rows, columns)
              .then(() => toast.success(`Exported ${count} row${count === 1 ? "" : "s"} as XLSX`, { important: true }))
              .catch((e) => toast.error(e instanceof Error ? e.message : "Excel export failed"));
          }}
        >
          <FileSpreadsheet /> {t("Export Excel")}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={empty}
          onSelect={() => {
            void copyText(toMarkdownTable(rows, columns))
              .then(() => toast.success("Markdown table copied", { important: true }))
              .catch(() => toast.error("Couldn't copy to clipboard"));
          }}
        >
          <ClipboardCopy /> {t("Copy as Markdown")}
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={empty}
          onSelect={() => {
            void copyText(toTsv(rows, columns))
              .then(() => toast.success("Table copied", { important: true }))
              .catch(() => toast.error("Couldn't copy to clipboard"));
          }}
        >
          <Table2 /> {t("Copy as table")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
