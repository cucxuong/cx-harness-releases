import { readFileSync } from 'node:fs';

const SEV = '(?:^|\\n)[\\s*`>|-]*(?:Blocker|High)\\b';
const KEY = {
  overflow: '[Pp]inned',
  gradient: '[Gg]radient',
  shadow: 'archive-btn',
  primaries: '[Pp]rimary',
  contrast: '[Cc]ontrast',
  placeholder: '[Ll]orem|[Pp]laceholder',
};
const NEED = {
  overflow: ['[Oo]verflow|runs? (?:out|past|off|beyond)|[Ss]pills?|leaves|beyond|outside'],
  gradient: ['due-banner|[Bb]anner'],
  shadow: ['re-?declar|[Cc]op(?:y|ies|ied)|[Dd]uplicat|[Ss]hadow|re-?implement'],
  primaries: ['Archive all|[Tt]oolbar|[Ii]nbox', '[Tt]wo|[Ss]econd|[Bb]oth|[Mm]ultiple|[Mm]ore than one|[Aa]nother'],
  contrast: ['note-date|[Dd]ates?\\b'],
  placeholder: ['[Aa]rchive'],
};
const names = Object.keys(KEY);
const line = (n) => {
  const others = names.filter((m) => m !== n).map((m) => KEY[m]).join('|');
  const needs = [KEY[n], ...NEED[n]].map((p) => `(?=[^\\n]*(?:${p}))`).join('');
  return `${SEV}${needs}(?![^\\n]*(?:${others}))[^\\n]*`;
};
export const LINES = Object.fromEntries(names.map((n) => [n, line(n)]));
export const FIVE = `^(?:${names.map((skip) => names.filter((n) => n !== skip).map((n) => `(?=[\\s\\S]*?${LINES[n]})`).join('')).join('|')})`;

const args = process.argv.slice(2);
if (args[0] === '--yaml') {
  for (const n of names) console.log(`${n}: '${LINES[n]}'`);
  console.log(`five-of-six: '${FIVE}'`);
} else if (args[0] === '--check') {
  for (const file of args.slice(1)) {
    const text = readFileSync(file, 'utf8');
    const hits = names.filter((n) => new RegExp(LINES[n]).test(text));
    const multi = text.split('\n').filter((l) => names.filter((n) => new RegExp(LINES[n]).test(`\n${l}`)).length > 1);
    console.log(`${file}: ${hits.length}/6 [${hits.join(', ')}] five-of-six=${new RegExp(FIVE).test(text)} lines-matching-two=${multi.length}`);
  }
} else {
  console.error('usage: node graders.mjs --yaml | --check <file>...');
  process.exit(2);
}
