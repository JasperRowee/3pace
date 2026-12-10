import { memo, useMemo } from "react";
import { highlightSegments } from "./highlight";

/** Read-only highlighted code (segments → spans; never innerHTML). */
export const CodeView = memo(function CodeView({ code, language }: { code: string; language: string | null }) {
  const segments = useMemo(() => highlightSegments(code, language), [code, language]);
  return (
    <pre className="tp-doc-code" data-language={language ?? undefined}>
      <code>
        {segments.map((s, i) =>
          s.cls.length ? (
            <span key={i} className={s.cls.join(" ")}>
              {s.text}
            </span>
          ) : (
            s.text
          ),
        )}
      </code>
    </pre>
  );
});
