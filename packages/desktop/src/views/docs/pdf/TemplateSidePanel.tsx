import { Eye, FileInput, Files, ImagePlus, LayoutTemplate, Sparkles, Stamp, Trash2, Type, Variable } from "lucide-react";
import { AiTargetPicker, type AiTargetOption } from "./aiTarget.tsx";
import { useRef, useState, type ChangeEvent, type ReactNode } from "react";
import { DEFAULT_TEMPLATE_LAYOUT, isSafeLayoutImage, sanitizeFontFamily, type LayoutImage, type PdfTemplateLayout } from "./templateLayout.ts";

const labelClass = "mb-1 block text-[11px] font-medium";
const inputClass = "tp-input h-[30px] w-full px-2.5 text-[12.5px]";

/** System fonts always offered; `queryLocalFonts()` (Chromium) adds the rest of the machine's families. */
export const FALLBACK_FONTS = [
  "PingFang SC",
  "Hiragino Sans GB",
  "Songti SC",
  "Kaiti SC",
  "Heiti SC",
  "Helvetica Neue",
  "Times New Roman",
  "Georgia",
  "Menlo",
];

export function SideSection({ icon, title, children, hint }: { icon: ReactNode; title: string; children: ReactNode; hint?: string }) {
  return (
    <section className="flex flex-col gap-2.5 pt-4" style={{ borderTop: "0.5px solid var(--edge-hairline)" }}>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11.5px] font-semibold" style={{ color: "var(--ink-secondary)" }}>
          {icon}
          <span>{title}</span>
        </div>
        {hint ? (
          <span className="text-[10.5px]" style={{ color: "var(--ink-muted)" }}>
            {hint}
          </span>
        ) : null}
      </div>
      {children}
    </section>
  );
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => (typeof r.result === "string" ? resolve(r.result) : reject(new Error("read failed")));
    r.onerror = () => reject(r.error ?? new Error("read failed"));
    r.readAsDataURL(file);
  });
}

function ImageSlot({
  kind,
  label,
  image,
  disabled,
  onChange,
  onError,
}: {
  kind: "logo" | "seal";
  label: string;
  image?: LayoutImage;
  disabled: boolean;
  onChange: (img: LayoutImage | undefined) => void;
  onError: (msg: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (e.target.value) e.target.value = "";
    if (!file) return;
    try {
      const src = await readAsDataUrl(file);
      if (!isSafeLayoutImage(src)) {
        onError(`${label}需为 PNG、JPEG 或 WebP，且不超过 512KB`);
        return;
      }
      onChange({ src, widthMm: image?.widthMm ?? (kind === "seal" ? 40 : 30) });
    } catch {
      onError(`读取${label}失败`);
    }
  };
  return (
    <div className="flex items-center gap-2">
      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        {...{ [`data-tp-upload-${kind}`]: "" }}
        onChange={(e) => void onFile(e)}
      />
      <button
        type="button"
        disabled={disabled}
        onClick={() => inputRef.current?.click()}
        className="tp-press flex h-[52px] w-[52px] shrink-0 items-center justify-center overflow-hidden rounded-[10px] disabled:opacity-45"
        style={{ background: "var(--bg-subtle)", border: "0.5px dashed var(--edge-strong)", color: "var(--ink-tertiary)" }}
        aria-label={`上传${label}`}
        title={`上传${label}（PNG / JPEG / WebP ≤ 512KB）`}
      >
        {image ? <img src={image.src} alt="" className="h-full w-full object-contain" /> : kind === "seal" ? <Stamp size={16} /> : <ImagePlus size={16} />}
      </button>
      <div className="min-w-0 flex-1">
        <span className={labelClass} style={{ color: "var(--ink-tertiary)" }}>
          {label}
        </span>
        <div className="flex items-center gap-1.5">
          <input
            type="number"
            min={8}
            max={80}
            disabled={disabled || !image}
            value={image?.widthMm ?? ""}
            onChange={(e) => image && onChange({ ...image, widthMm: Math.max(8, Math.min(80, Number(e.target.value) || 8)) })}
            className={`${inputClass} tp-tabular w-[72px]`}
            aria-label={`${label}宽度（mm）`}
          />
          <span className="text-[11px]" style={{ color: "var(--ink-muted)" }}>
            mm
          </span>
          {image ? (
            <button
              type="button"
              disabled={disabled}
              onClick={() => onChange(undefined)}
              className="ml-auto inline-flex h-6 w-6 items-center justify-center rounded-[6px] border-0 bg-transparent hover:bg-[var(--bg-subtle)]"
              style={{ color: "var(--ink-tertiary)" }}
              aria-label={`移除${label}`}
            >
              <Trash2 size={12.5} />
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** Logo / seal upload, local font, page margins, header & footer. */
export function TemplateLayoutSection({
  layout,
  readOnly,
  onChange,
  onError,
}: {
  layout: PdfTemplateLayout;
  readOnly: boolean;
  onChange: (next: PdfTemplateLayout) => void;
  onError: (msg: string) => void;
}) {
  const [fonts, setFonts] = useState<string[]>(FALLBACK_FONTS);
  const [fontsLoaded, setFontsLoaded] = useState(false);
  const loadLocalFonts = async () => {
    if (fontsLoaded) return;
    setFontsLoaded(true);
    const q = (window as unknown as { queryLocalFonts?: () => Promise<Array<{ family: string }>> }).queryLocalFonts;
    if (typeof q !== "function") return;
    try {
      const families = new Set(FALLBACK_FONTS);
      for (const f of await q()) {
        const name = sanitizeFontFamily(f.family);
        if (name) families.add(name);
        if (families.size >= 300) break;
      }
      setFonts([...families].sort((a, b) => a.localeCompare(b, "zh-CN")));
    } catch {
      // permission denied → keep fallbacks
    }
  };
  const m = layout.marginsMm;
  const setMargin = (side: keyof PdfTemplateLayout["marginsMm"], raw: string) => {
    const n = Number(raw);
    onChange({ ...layout, marginsMm: { ...m, [side]: Number.isFinite(n) ? Math.max(0, Math.min(60, n)) : 0 } });
  };
  const font = layout.fontFamily ?? "";
  const fontOptions = font && !fonts.includes(font) ? [font, ...fonts] : fonts;
  return (
    <SideSection icon={<LayoutTemplate size={13} />} title="版式" hint="Logo · 公章 · 字体 · 页边距">
      <div className="grid grid-cols-1 gap-2.5">
        <ImageSlot kind="logo" label="Logo" image={layout.logo} disabled={readOnly} onError={onError} onChange={(logo) => onChange({ ...layout, logo })} />
        <ImageSlot kind="seal" label="公章" image={layout.seal} disabled={readOnly} onError={onError} onChange={(seal) => onChange({ ...layout, seal })} />
      </div>
      <label>
        <span className={labelClass} style={{ color: "var(--ink-tertiary)" }}>
          <Type size={11} className="mr-1 inline" />
          本机字体
        </span>
        <select
          data-tp-font=""
          disabled={readOnly}
          value={font}
          onFocus={() => void loadLocalFonts()}
          onMouseDown={() => void loadLocalFonts()}
          onChange={(e) => onChange({ ...layout, fontFamily: sanitizeFontFamily(e.target.value) || undefined })}
          className={inputClass}
        >
          <option value="">模板默认字体</option>
          {fontOptions.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
      </label>
      <div>
        <span className={labelClass} style={{ color: "var(--ink-tertiary)" }}>
          页边距（mm，0 = 模板默认）
        </span>
        <div className="grid grid-cols-4 gap-1.5">
          {(["top", "right", "bottom", "left"] as const).map((side) => (
            <label key={side} className="flex flex-col items-center gap-0.5">
              <input
                type="number"
                min={0}
                max={60}
                disabled={readOnly}
                data-tp-margin={side}
                value={m[side]}
                onChange={(e) => setMargin(side, e.target.value)}
                className={`${inputClass} tp-tabular text-center`}
                aria-label={`${{ top: "上", right: "右", bottom: "下", left: "左" }[side]}边距`}
              />
              <span className="text-[10px]" style={{ color: "var(--ink-muted)" }}>
                {{ top: "上", right: "右", bottom: "下", left: "左" }[side]}
              </span>
            </label>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2.5">
        <label>
          <span className={labelClass} style={{ color: "var(--ink-tertiary)" }}>
            页眉
          </span>
          <input
            data-tp-header=""
            disabled={readOnly}
            value={layout.headerText ?? ""}
            onChange={(e) => onChange({ ...layout, headerText: e.target.value || undefined })}
            placeholder="如：机密 · 仅限内部"
            className={inputClass}
          />
        </label>
        <label>
          <span className={labelClass} style={{ color: "var(--ink-tertiary)" }}>
            页脚
          </span>
          <input
            data-tp-footer=""
            disabled={readOnly}
            value={layout.footerText ?? ""}
            onChange={(e) => onChange({ ...layout, footerText: e.target.value || undefined })}
            placeholder="如：公司名 · 电话"
            className={inputClass}
          />
        </label>
      </div>
      {layout !== DEFAULT_TEMPLATE_LAYOUT && !readOnly ? (
        <button
          type="button"
          onClick={() => onChange({ ...DEFAULT_TEMPLATE_LAYOUT, ...(layout.variables ? { variables: layout.variables } : {}) })}
          className="self-start border-0 bg-transparent p-0 text-[11px] underline"
          style={{ color: "var(--ink-tertiary)" }}
        >
          恢复默认版式
        </button>
      ) : null}
    </SideSection>
  );
}

/** One input per `{{field}}` placeholder of the template. */
export function TemplateVariablesSection({
  fields,
  values,
  readOnly,
  onChange,
}: {
  fields: string[];
  values: Record<string, string>;
  readOnly: boolean;
  onChange: (next: Record<string, string>) => void;
}) {
  return (
    <SideSection icon={<Variable size={13} />} title="字段变量" hint={fields.length ? `${fields.length} 个 {{字段}}` : undefined}>
      {fields.length === 0 ? (
        <p className="text-[11.5px] leading-[1.6]" style={{ color: "var(--ink-tertiary)" }}>
          在模板 HTML 中写 <code className="font-mono-code">{"{{客户名称}}"}</code> 即可生成可填写字段；也可从旧 PDF 自动提取。
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-2">
          {fields.map((f) => (
            <label key={f}>
              <span className={labelClass} style={{ color: "var(--ink-tertiary)" }}>
                {f}
              </span>
              <input
                data-tp-variable={f}
                disabled={readOnly}
                value={values[f] ?? ""}
                onChange={(e) => onChange({ ...values, [f]: e.target.value })}
                className={inputClass}
              />
            </label>
          ))}
        </div>
      )}
    </SideSection>
  );
}

/** Paste rows (CSV with header, or the JSON array a bot fills in chat) → one A4 page per row. */
export function TemplateBatchSection({
  text,
  rowsCount,
  busy,
  disabled,
  onText,
  onExport,
}: {
  text: string;
  rowsCount: number;
  busy: boolean;
  disabled: boolean;
  onText: (t: string) => void;
  onExport: () => void;
}) {
  return (
    <SideSection icon={<Files size={13} />} title="批量出片" hint={rowsCount ? `${rowsCount} 份` : "CSV / JSON"}>
      <textarea
        data-tp-batch-input=""
        rows={4}
        value={text}
        onChange={(e) => onText(e.target.value)}
        placeholder={'客户,金额\nACME,100\n或在对话里让 AI 生成 JSON 数组后粘贴：[{"客户":"ACME"}]'}
        className="tp-input font-mono-code w-full resize-y px-2.5 py-1.5 text-[11.5px] leading-[1.55]"
      />
      <button
        type="button"
        disabled={disabled || busy || rowsCount === 0}
        onClick={onExport}
        className="tp-press inline-flex h-[30px] items-center justify-center gap-1.5 rounded-full border-0 px-3 text-[12px] font-medium disabled:opacity-40"
        style={{ background: "var(--accent)", color: "var(--accent-ink)" }}
      >
        <Files size={12.5} />
        <span>批量出片</span>
      </button>
    </SideSection>
  );
}

/**
 * Chat fill-in: ask a chosen group / bot to fill the template fields → its JSON rows are listed here, each row can
 * be previewed in the A4 sandbox, and nothing is exported until "确认 N 份并批量出片".
 */
export function TemplateAiFillSection({
  fields,
  targets,
  target,
  onTarget,
  bots = [],
  bot = null,
  onBot,
  request,
  onRequest,
  onSend,
  sending,
  waiting,
  rows,
  previewIndex,
  onPreview,
  onConfirm,
  exporting,
  disabled,
}: {
  fields: readonly string[];
  targets: readonly AiTargetOption[];
  target: string;
  onTarget: (threadId: string) => void;
  /** bots that may answer in the chosen conversation; the request is bound to exactly one of them */
  bots?: ReadonlyArray<{ id: string; name: string }>;
  bot?: string | null;
  onBot?: (botId: string) => void;
  request: string;
  onRequest: (t: string) => void;
  onSend: () => void;
  sending: boolean;
  waiting: boolean;
  rows: ReadonlyArray<Record<string, string>>;
  previewIndex: number | null;
  onPreview: (i: number | null) => void;
  onConfirm: () => void;
  exporting: boolean;
  disabled: boolean;
}) {
  const summary = (row: Record<string, string>) =>
    fields
      .map((f) => row[f])
      .filter((v): v is string => Boolean(v && v.trim()))
      .slice(0, 2)
      .join(" · ") || "（空）";
  return (
    <SideSection icon={<Sparkles size={13} />} title="对话填数" hint={fields.length ? `${fields.length} 个字段` : "模板暂无字段"}>
      <AiTargetPicker options={targets} value={target} onChange={onTarget} disabled={disabled || sending} />
      {target && bots.length > 1 ? (
        <div data-tp-ai-fill-bots="" className="flex flex-col gap-1.5">
          <span className="text-[11.5px]" style={{ color: "var(--ink-tertiary)" }}>
            由哪个 Bot 回复
          </span>
          <div className="flex flex-wrap gap-1">
            {bots.map((b) => {
              const active = b.id === bot;
              return (
                <button
                  key={b.id}
                  type="button"
                  data-tp-ai-fill-bot={b.id}
                  aria-pressed={active}
                  disabled={disabled || sending}
                  onClick={() => onBot?.(b.id)}
                  className="tp-press inline-flex h-6 max-w-[160px] cursor-pointer items-center rounded-full px-2 text-[11.5px] disabled:opacity-40"
                  style={{
                    background: active ? "var(--accent)" : "var(--bg-card)",
                    color: active ? "var(--accent-ink)" : "var(--ink-secondary)",
                    border: "0.5px solid var(--edge-hairline)",
                  }}
                >
                  <span className="truncate">{b.name}</span>
                </button>
              );
            })}
          </div>
          {!bot ? (
            <span className="text-[11px] leading-[1.5]" style={{ color: "var(--ink-muted)" }}>
              群里有多个 Bot，先选一个；只采用它对本次请求的回复。
            </span>
          ) : null}
        </div>
      ) : null}
      <textarea
        data-tp-ai-fill-request=""
        rows={2}
        value={request}
        disabled={disabled}
        onChange={(e) => onRequest(e.target.value)}
        placeholder="例如：给 ACME 和 Globex 各出一份报价，金额见上次聊天"
        className="tp-input w-full resize-y px-2.5 py-1.5 text-[12px] leading-[1.55]"
      />
      <button
        type="button"
        disabled={disabled || sending || !target || !bot || fields.length === 0}
        onClick={onSend}
        className="tp-chip self-start disabled:opacity-40"
      >
        <Sparkles size={12.5} strokeWidth={1.8} />
        <span>让 AI 填数</span>
      </button>
      {waiting && rows.length === 0 ? (
        <span data-tp-ai-fill-waiting="" role="status" className="text-[11.5px]" style={{ color: "var(--ink-tertiary)" }}>
          已发送，等待 AI 在对话里回复 JSON…
        </span>
      ) : null}
      {rows.length ? (
        <>
          <ul className="m-0 flex max-h-[200px] list-none flex-col overflow-y-auto p-0">
            {rows.map((row, i) => (
              <li
                key={i}
                data-tp-ai-fill-row={i}
                className="flex items-center gap-2 py-1 text-[12px]"
                style={{ borderTop: i ? "0.5px solid var(--edge-hairline)" : undefined, color: "var(--ink-secondary)" }}
              >
                <span className="tp-tabular w-5 shrink-0 text-right" style={{ color: "var(--ink-muted)" }}>
                  {i + 1}
                </span>
                <span className="min-w-0 flex-1 truncate">{summary(row)}</span>
                <button
                  type="button"
                  data-tp-ai-fill-preview=""
                  aria-pressed={previewIndex === i}
                  aria-label={`预览第 ${i + 1} 份`}
                  onClick={() => onPreview(previewIndex === i ? null : i)}
                  className="tp-press inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-full border-0 px-2 text-[11.5px]"
                  style={{ background: previewIndex === i ? "var(--accent)" : "var(--bg-card)", color: previewIndex === i ? "var(--accent-ink)" : "var(--ink-primary)" }}
                >
                  <Eye size={11.5} />
                  <span>预览</span>
                </button>
              </li>
            ))}
          </ul>
          <button
            type="button"
            data-tp-ai-fill-confirm=""
            disabled={exporting}
            onClick={onConfirm}
            className="tp-press inline-flex h-[30px] items-center justify-center gap-1.5 rounded-full border-0 px-3 text-[12px] font-medium disabled:opacity-40"
            style={{ background: "var(--accent)", color: "var(--accent-ink)" }}
          >
            <Files size={12.5} />
            <span className="tp-tabular">确认 {rows.length} 份并批量出片</span>
          </button>
        </>
      ) : null}
    </SideSection>
  );
}

/** Old PDF → reusable template with {{fields}}. */
export function TemplateExtractSection({ disabled, busy, onFile }: { disabled: boolean; busy: boolean; onFile: (file: File) => void }) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  return (
    <SideSection icon={<FileInput size={13} />} title="从旧 PDF 生成模板">
      <input
        ref={inputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        data-tp-extract-pdf=""
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (e.target.value) e.target.value = "";
          if (f) onFile(f);
        }}
      />
      <button
        type="button"
        disabled={disabled || busy}
        onClick={() => inputRef.current?.click()}
        className="tp-chip self-start"
        title="识别「标签：值」生成 {{字段}}，原值作为默认填写"
      >
        <FileInput size={12.5} strokeWidth={1.8} />
        <span>{busy ? "识别中…" : "选择 PDF 提取字段"}</span>
      </button>
    </SideSection>
  );
}
