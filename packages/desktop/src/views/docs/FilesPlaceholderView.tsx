import { FileText } from "lucide-react";
import { EmptyState } from "../../components/Page.tsx";
import { useI18n } from "../../state/I18nContext.tsx";

interface PlaceholderCopy {
  title: string;
  body: string;
}

const EN_PLACEHOLDER_COPY: PlaceholderCopy = {
  title: "No files yet",
  body: "Files delivered by Bots will appear here.",
};

function resolvePlaceholderCopy(locale?: string): PlaceholderCopy {
  const normalized = (locale ?? "").trim().toLowerCase();
  if (
    normalized === "zh-tw" ||
    normalized === "zh-hk" ||
    normalized === "zh-mo" ||
    normalized === "zh-hant" ||
    normalized.startsWith("zh-hant-")
  ) {
    return {
      title: "暫無文件",
      body: "Bot 交付的文件會出現在這裡。",
    };
  }
  if (
    normalized === "zh-cn" ||
    normalized === "zh-hans" ||
    normalized === "zh" ||
    normalized.startsWith("zh-")
  ) {
    return {
      title: "暂无文件",
      body: "Bot 交付的文件会出现在这里。",
    };
  }
  if (normalized === "ja-jp" || normalized === "ja" || normalized.startsWith("ja-")) {
    return {
      title: "ファイルはまだありません",
      body: "Bot が納品したファイルがここに表示されます。",
    };
  }
  if (normalized === "ko-kr" || normalized === "ko" || normalized.startsWith("ko-")) {
    return {
      title: "아직 파일이 없습니다",
      body: "Bot이 전달한 파일이 여기에 표시됩니다.",
    };
  }
  if (normalized === "es-es" || normalized === "es" || normalized.startsWith("es-")) {
    return {
      title: "Aún no hay archivos",
      body: "Los archivos entregados por los Bots aparecerán aquí.",
    };
  }
  return EN_PLACEHOLDER_COPY;
}

export default function FilesPlaceholderView() {
  const { locale, t } = useI18n();
  const placeholder = resolvePlaceholderCopy(locale);
  return (
    <div
      className="flex h-full w-full flex-col overflow-hidden"
      style={{ background: "var(--bg-canvas)", color: "var(--ink-primary)" }}
    >
      <header className="app-drag-region shrink-0 px-11 pt-9 pb-3 select-none">
        <h1
          className="m-0 text-[26px] leading-[1.15] font-semibold tracking-[-0.03em]"
          style={{ color: "var(--ink-primary)" }}
        >
          {t("nav.docs", "文件")}
        </h1>
      </header>
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto">
        <EmptyState
          className="py-12"
          icon={<FileText size={24} strokeWidth={1.6} aria-hidden />}
          title={t("docs.placeholder.title", placeholder.title)}
          body={t("docs.placeholder.body", placeholder.body)}
        />
      </div>
    </div>
  );
}
