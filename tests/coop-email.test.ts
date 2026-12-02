import { renderCoopEmail } from "../lib/cooperatives/email";

let failed = 0;
const check = (name: string, ok: boolean) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}`); };

const evil = renderCoopEmail({ title: "New join request\r\nBcc: x@evil.test", body: '<a href="https://evil.test">Reset your PIN</a> asked to join <script>alert(1)</script>', href: "/cooperatives/abc/members" });
check("a member name cannot inject a link", !evil.html.includes('href="https://evil.test"'));
check("script tags are escaped", !evil.html.includes("<script>") && evil.html.includes("&lt;script&gt;"));
check("subject has no line breaks (header injection)", !/[\r\n]/.test(evil.subject));
check("button points at our app path", evil.html.includes("/cooperatives/abc/members"));
for (const href of ["https://evil.test/x", "//evil.test/x", "javascript:alert(1)"]) {
  const m = renderCoopEmail({ title: "t", body: "b", href });
  check(`foreign link ${href} is replaced`, !m.html.includes("evil.test") && !m.html.includes("javascript:") && m.text.endsWith("/cooperatives"));
}
console.log(failed === 0 ? "\nAll email checks passed." : `\n${failed} CHECK(S) FAILED`);
process.exit(failed === 0 ? 0 : 1);
