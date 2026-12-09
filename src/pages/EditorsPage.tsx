import "../styles/workspace-stage.css";
import "../styles/editors-page.css";
import { useEffect, useState } from "react";
import { ArrowLeft, ArrowUpRight, ShieldCheck } from "lucide-react";
import { EDITOR_SPECS, HOSTING_PILLARS, type EditorPhase } from "../config/editors.ts";
import {
  SITE_CONFIG,
  fetchLiveGitHubData,
  getInitialSiteData,
  type LiveSiteData,
} from "../config/site.ts";
import { useLang } from "../i18n/useLang.ts";
import { RealBotAvatar, V4_BOT_ROSTER } from "../components/RealAvatars.tsx";
import { SiteFooter } from "../components/SiteFooter.tsx";
import { SiteHeader } from "../components/SiteHeader.tsx";

type FilterKind = "all" | EditorPhase;

export function EditorsPage() {
  const [lang, setLang] = useLang();
  const zh = lang === "zh";
  const [siteData, setSiteData] = useState<LiveSiteData>(() => getInitialSiteData());
  const [filter, setFilter] = useState<FilterKind>("all");

  useEffect(() => {
    document.title = zh
      ? "编辑器矩阵与本地文件托管 — 3pace"
      : "Editors & Local File Vault — 3pace";
  }, [zh]);

  useEffect(() => {
    let active = true;
    void fetchLiveGitHubData(siteData).then((next) => {
      if (active) setSiteData(next);
    });
    return () => {
      active = false;
    };
  }, []);

  const visibleEditors =
    filter === "all" ? EDITOR_SPECS : EDITOR_SPECS.filter((item) => item.phase === filter);

  const filterOptions: readonly { id: FilterKind; zh: string; en: string }[] = [
    { id: "all", zh: "全部 9 类", en: "All 9" },
    { id: "phase1", zh: "Phase 1 · 首批验收", en: "Phase 1 · First Wave" },
    { id: "phase2", zh: "Phase 2 · 表格与视觉", en: "Phase 2 · Sheets & Visual" },
    { id: "phase3", zh: "Phase 3 · 专业出片", en: "Phase 3 · Media Studio" },
  ];

  return (
    <>
      <SiteHeader
        activePage="editors"
        lang={lang}
        onToggleLang={() => setLang(zh ? "en" : "zh")}
        siteData={siteData}
      />

      <main className="ep-main">
        <div className="container">
          <header className="ep-hero">
            <a href="./index.html" className="ep-back-link">
              <ArrowLeft size={15} aria-hidden="true" />
              <span>{zh ? "返回首页" : "Back to Home"}</span>
            </a>

            <p className="ep-kicker">
              {zh ? "UNIFIED LOCAL VAULT & 9 EDITORS" : "UNIFIED LOCAL VAULT & 9 EDITORS"}
            </p>

            <h1 className="ep-title">
              {zh
                ? "行业级开源内核，统一本地托管与原位 AI 审阅。"
                : "Industry-grade open cores. Unified local vault & inline AI review."}
            </h1>

            <p className="ep-lead">
              {zh
                ? "每个编辑器都先做到独立好用，再接入统一选区胶囊、画布原位 Diff 与写前自动快照。所有格式、导入导出、移动端范围与 AI 粒度均以实际验收结果为准。"
                : "Every editor is crafted to stand on its own first, then wired into shared selection context pills, inline diffs, and pre-write snapshots—shipped honestly as each passes QA."}
            </p>

            <div className="ep-license-note">
              <ShieldCheck size={14} aria-hidden="true" />
              <span>
                {zh
                  ? "全栈采用 MIT / Apache-2.0 开源选型 · 零闭源收费墙"
                  : "100% MIT / Apache-2.0 editor cores · Zero proprietary paywalls"}
              </span>
            </div>
          </header>

          {/* 4 Unified Hosting & AI Foundation Pillars */}
          <section
            className="ep-pillars"
            aria-label={zh ? "统一文件托管与 AI 协作底座" : "Unified hosting and AI foundation"}
          >
            {HOSTING_PILLARS.map((pillar) => (
              <div key={pillar.num}>
                <span className="ep-pillar-num tabular">{pillar.num}</span>
                <h2 className="ep-pillar-title">{zh ? pillar.titleZh : pillar.titleEn}</h2>
                <p className="ep-pillar-desc">{zh ? pillar.descZh : pillar.descEn}</p>
              </div>
            ))}
          </section>

          {/* Filter Bar */}
          <div className="ep-filter-bar">
            <div className="ep-filter-pills" role="tablist" aria-label={zh ? "按验收阶段筛选" : "Filter by rollout phase"}>
              {filterOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  role="tab"
                  aria-selected={filter === opt.id}
                  className={`ep-filter-btn ${filter === opt.id ? "is-active" : ""}`}
                  onClick={() => setFilter(opt.id)}
                >
                  {zh ? opt.zh : opt.en}
                </button>
              ))}
            </div>
            <span className="ep-count-note tabular">
              {zh
                ? `显示 ${visibleEditors.length} / ${EDITOR_SPECS.length} 类编辑器`
                : `Showing ${visibleEditors.length} of ${EDITOR_SPECS.length} editors`}
            </span>
          </div>

          {/* Swiss Hairline Catalog */}
          <div className="ep-catalog">
            {visibleEditors.map((ed) => (
              <article key={ed.id} id={ed.id} className="ep-entry">
                <div>
                  <div className="ep-entry-head">
                    <RealBotAvatar
                      bot={V4_BOT_ROSTER[ed.botShape]}
                      size={44}
                      state="idle"
                      interactive={true}
                      playing={true}
                    />
                    <div>
                      <span className="ep-entry-num tabular">
                        {ed.num} · {ed.kindTag}
                      </span>
                      <h2 className="ep-entry-title">{zh ? ed.titleZh : ed.titleEn}</h2>
                      <div className="ep-entry-meta">
                        <span
                          className={`ep-entry-status ${ed.phase === "phase1" ? "is-phase1" : ""}`}
                        >
                          {zh ? ed.statusZh : ed.statusEn}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{ed.license}</span>
                      </div>
                    </div>
                  </div>

                  <p className="ep-entry-tagline">{zh ? ed.taglineZh : ed.taglineEn}</p>

                  <div className="ep-spec-table">
                    <div className="ep-spec-row">
                      <span className="ep-spec-k">{zh ? "行业内核" : "KERNEL"}</span>
                      <span className="ep-spec-v">{ed.kernel}</span>
                    </div>
                    <div className="ep-spec-row">
                      <span className="ep-spec-k">{zh ? "单色 UI" : "UI CRAFT"}</span>
                      <span className="ep-spec-v">{zh ? ed.uiZh : ed.uiEn}</span>
                    </div>
                    <div className="ep-spec-row">
                      <span className="ep-spec-k">{zh ? "AI 粒度" : "AI OPS"}</span>
                      <span className="ep-spec-v">
                        {zh ? ed.aiGranularityZh : ed.aiGranularityEn}
                      </span>
                    </div>
                    <div className="ep-spec-row">
                      <span className="ep-spec-k">{zh ? "格式导出" : "FORMATS"}</span>
                      <span className="ep-spec-v">{zh ? ed.formatsZh : ed.formatsEn}</span>
                    </div>
                    <div className="ep-spec-row">
                      <span className="ep-spec-k">{zh ? "移动端" : "MOBILE"}</span>
                      <span className="ep-spec-v">{zh ? ed.mobileZh : ed.mobileEn}</span>
                    </div>
                  </div>
                </div>

                <div className="em-preview-box">
                  <div className="ws-slice-head">
                    <span className="ws-file-crumb">
                      <span className="ws-file-dot" aria-hidden="true" />
                      <span>{ed.slicePreview.fileName}</span>
                    </span>
                    <span className="ws-slice-meta">
                      {zh ? ed.slicePreview.metaZh : ed.slicePreview.metaEn}
                    </span>
                  </div>

                  <div className="em-preview-lines">
                    {ed.slicePreview.lines.map((line, i) => (
                      <div
                        key={`${ed.id}-${i}`}
                        className={`em-preview-line ${
                          line.tone === "del"
                            ? "is-del"
                            : line.tone === "add"
                              ? "is-add"
                              : line.tone === "accent"
                                ? "is-accent"
                                : ""
                        }`}
                      >
                        <span className="em-preview-lbl">{line.label}</span>
                        <span>{zh ? line.textZh : line.textEn}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </article>
            ))}
          </div>

          <div className="ep-bottom-cta">
            <p className="ep-bottom-copy">
              {zh
                ? "想追踪每个编辑器的实时验收进度与开源代码？"
                : "Follow live QA progress and open-source commits on GitHub."}
            </p>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <a href="./index.html#download" className="btn btn-primary btn-sm">
                {zh ? "下载 3pace" : "Download 3pace"}
              </a>
              <a
                href={SITE_CONFIG.githubUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="pill-ghost"
              >
                <span>GitHub</span>
                <ArrowUpRight size={14} aria-hidden="true" />
              </a>
            </div>
          </div>
        </div>
      </main>

      <SiteFooter lang={lang} />
    </>
  );
}
