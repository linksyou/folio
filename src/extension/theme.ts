/** Shared by the bilingual reader, the settings preview and injected web text. */
export const readingInk = { label: "青黛", light: "#30566b", dark: "#b1cfde" } as const;

/** Shared by extension pages and the inner controls in a shadow root. */
export function readingTheme(selector: string) {
  return `/* 朱批 · ink, paper and vermilion. */
${selector} {
  color-scheme: light dark;
  --paper: #fcf9f1;
  --canvas: #f8f5ed;
  --raised: #fffdf7;
  --reading-ink: ${readingInk.light};
  --rail-paper: #e6ece9;
  --rail-ink: #435555;
  --rail-line: #d4ded9;
  --settings-paper: #fbfaf6;
  --settings-rule: #e4e1d8;
  --ink: #26221e;
  --muted: #5f574f;
  --rule: #dfd8ca;
  --line: #cdc5b7;
  --wash: #f1ede3;
  --accent: #b23a21;
  --action: #c43d20;
  --on-action: #fffbf5;
  --hover: #ab3117;
  --tint: #f4e1d5;
  --switch: #847869;
  --success: #35624e;
  --error: #9e281b;
  --warning: #fbece4;
  --radius: 6px;
  --shadow: 0 1px 3px #26180009, 0 7px 22px #3f2c1014, 0 22px 56px #3f2c100d;
  --song: "Songti SC", STSong, "Noto Serif CJK SC", "Source Han Serif SC", SimSun, serif;
  --serif: "Iowan Old Style", "Palatino Linotype", Georgia, var(--song);
  --book: Baskerville, "Iowan Old Style", "Times New Roman", var(--song);
  --text: -apple-system, BlinkMacSystemFont, system-ui, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  --ease: cubic-bezier(.21,.72,.25,1);
}
@media (prefers-color-scheme: dark) {
  ${selector} {
    --paper: #24211d;
    --canvas: #1e1b18;
    --raised: #302c28;
    --reading-ink: ${readingInk.dark};
    --rail-paper: #1a2527;
    --rail-ink: #b8c9c9;
    --rail-line: #344042;
    --settings-paper: #232220;
    --settings-rule: #423f39;
    --ink: #eee9df;
    --muted: #c6bdb0;
    --rule: #403b33;
    --line: #524b41;
    --wash: #302c26;
    --accent: #f88f70;
    --action: #ee8263;
    --on-action: #321b13;
    --hover: #ff9c80;
    --tint: #492e25;
    --switch: #938779;
    --success: #9ed4b8;
    --warning: #402b25;
    --error: #ffa08d;
    --shadow: 0 1px 3px #08080733, 0 10px 35px #0808074a;
  }
}
`;
}
