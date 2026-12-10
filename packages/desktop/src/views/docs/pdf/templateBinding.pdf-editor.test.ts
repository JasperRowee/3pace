import { describe, expect, it } from "vitest";
import { bindTemplate, buildBatchHtml, extractTemplateFields, parseBatchRows } from "./templateBinding.ts";
import { extractTemplateFromLines } from "./templateExtract.ts";

describe("templateBinding", () => {
  it("lists unique {{fields}} in order, including CJK names", () => {
    expect(extractTemplateFields("<p>{{客户名称}} {{ amount }} {{客户名称}} {{bad name}} {{a.b}}</p>")).toEqual([
      "客户名称",
      "amount",
      "a.b",
    ]);
  });

  it("binds values and HTML-escapes them (no markup / script injection)", () => {
    const out = bindTemplate("<td>{{name}}</td><td>{{x}}</td>", {
      name: `<img src=x onerror="alert(1)"></script>`,
      x: "第一行\n第二行",
    });
    expect(out).toBe("<td>&lt;img src=x onerror=&quot;alert(1)&quot;&gt;&lt;/script&gt;</td><td>第一行<br>第二行</td>");
    expect(out).not.toMatch(/<img|<\/script>/);
  });

  it("leaves missing fields blank by default, or keeps them when asked", () => {
    expect(bindTemplate("a{{m}}b", {})).toBe("ab");
    expect(bindTemplate("a{{m}}b", {}, { missing: "keep" })).toBe("a{{m}}b");
  });

  it("does not re-expand placeholders that appear inside values", () => {
    expect(bindTemplate("{{a}}|{{b}}", { a: "{{b}}", b: "B" })).toBe("{{b}}|B");
  });

  it("parses batch rows from CSV and from JSON arrays", () => {
    expect(parseBatchRows("客户,金额\nACME,100\n\"Beta, Inc\",200")).toEqual([
      { 客户: "ACME", 金额: "100" },
      { 客户: "Beta, Inc", 金额: "200" },
    ]);
    expect(parseBatchRows('[{"客户":"ACME","金额":100},{"客户":"B"}]')).toEqual([
      { 客户: "ACME", 金额: "100" },
      { 客户: "B" },
    ]);
    expect(parseBatchRows("")).toEqual([]);
    expect(parseBatchRows("[1,2]")).toEqual([]);
  });

  it("builds one page-broken section per batch row (A4 batch output)", () => {
    const html = "<!DOCTYPE html><html><head><style>.t{color:#111}</style></head><body><h1>{{客户}}</h1></body></html>";
    const out = buildBatchHtml(html, [{ 客户: "ACME" }, { 客户: "<b>Beta</b>" }]);
    expect(out.match(/class="tp-batch-page"/g)).toHaveLength(2);
    expect(out).toContain("<h1>ACME</h1>");
    expect(out).toContain("&lt;b&gt;Beta&lt;/b&gt;");
    expect(out).toContain(".t{color:#111}");
    expect(out).toMatch(/break-after:\s*page/);
  });
});

describe("templateExtract (old PDF → reusable template)", () => {
  it("turns 标签：值 lines into {{fields}} and keeps other text", () => {
    const t = extractTemplateFromLines(["采购合同", "客户名称：ACME 有限公司", "合同金额: ¥100,000", "双方本着平等互利原则签订本合同。"]);
    expect(t.fields).toEqual([
      { key: "客户名称", label: "客户名称", sample: "ACME 有限公司" },
      { key: "合同金额", label: "合同金额", sample: "¥100,000" },
    ]);
    expect(t.html).toContain("{{客户名称}}");
    expect(t.html).toContain("{{合同金额}}");
    expect(t.html).toContain("<h1>采购合同</h1>");
    expect(t.html).toContain("双方本着平等互利原则签订本合同。");
    expect(t.html).not.toContain("ACME 有限公司");
    expect(t.html).toMatch(/^<!DOCTYPE html>/);
  });

  it("escapes source text and de-duplicates repeated labels", () => {
    const t = extractTemplateFromLines(["<script>x</script>", "日期：2024-01-01", "日期：2024-02-02"]);
    expect(t.html).not.toContain("<script>x");
    expect(t.fields.map((f) => f.key)).toEqual(["日期", "日期_2"]);
  });
});

describe("bindTemplateForPreview (Astra rework #3: field-only inline editing)", () => {
  it("wraps text placeholders in editable field spans, escapes values, leaves attributes / <title> plain", async () => {
    const { bindTemplateForPreview } = await import("./templateBinding.ts");
    const html = `<html><head><title>{{客户}}</title></head><body><h1 title="{{客户}}">{{客户}}</h1><p>{{ 金额 }}</p><p>{{未填}}</p></body></html>`;
    const out = bindTemplateForPreview(html, { 客户: "<ACME>", 金额: "1\n2" });
    expect(out).toContain('<h1 title="&lt;ACME&gt;"><span data-tp-field="客户">&lt;ACME&gt;</span></h1>');
    expect(out).toContain('<span data-tp-field="金额">1<br>2</span>');
    expect(out).toContain('<span data-tp-field="未填">{{未填}}</span>');
    expect(out).toContain("<title>&lt;ACME&gt;</title>");
  });
});
