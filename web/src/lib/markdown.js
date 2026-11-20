// Bộ chuyển Markdown tối giản, thoát HTML trước khi render để chống XSS

// Thoát các ký tự HTML đặc biệt trong chuỗi
export function escapeHtml(value) {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

// Chuyển văn bản Markdown đơn giản sang HTML an toàn
export function renderMarkdown(text) {
  if (!text) return "";

  const codeBlocks = [];
  // Tách khối mã ra trước để nội dung bên trong không bị xử lý định dạng
  let html = escapeHtml(text).replace(/```([a-zA-Z0-9_+-]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    const index = codeBlocks.push({ lang, code: code.replace(/\n$/, "") }) - 1;
    return `\u0000CODE${index}\u0000`;
  });

  html = html
    .replace(/`([^`\n]+)`/g, "<code>$1</code>")
    .replace(/^### (.*)$/gm, '<div class="md-h3">$1</div>')
    .replace(/^## (.*)$/gm, '<div class="md-h2">$1</div>')
    .replace(/^# (.*)$/gm, '<div class="md-h1">$1</div>')
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/^&gt; (.*)$/gm, '<blockquote class="md-quote">$1</blockquote>');

  // Gom các dòng "- " liền nhau thành một danh sách
  html = html.replace(/(^|\n)((?:- [^\n]*(?:\n|$))+)/g, (match, lead, block) => {
    const items = block
      .split("\n")
      .filter((line) => line.startsWith("- "))
      .map((line) => `<li>${line.slice(2)}</li>`)
      .join("");
    return `${lead}<ul class="md-list">${items}</ul>\n`;
  });

  html = html.replace(/\n/g, "<br>");

  // Khôi phục khối mã sau khi đã xử lý xong phần còn lại
  html = html.replace(/\u0000CODE(\d+)\u0000/g, (_, index) => {
    const block = codeBlocks[Number(index)];
    const lang = block.lang || "code";
    return (
      `<div class="md-code"><div class="md-code__bar"><span>${escapeHtml(lang)}</span>` +
      `<button type="button" class="md-copy" data-md-copy="1">Sao chép</button></div>` +
      `<pre><code>${block.code}</code></pre></div>`
    );
  });

  return html;
}
