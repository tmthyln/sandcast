// Parity cases. Every fixture below is present (as a handle for sandcast, as a file for bash) in
// every case, so scripts refer to them by name.
//
// - CASES: sandcast must match the reference exactly (stdout, exit status, files written). If the
//   reference fails (writes to stderr), sandcast must fail too.
// - REJECTED: things the reference accepts that sandcast deliberately refuses. These must fail
//   loudly (non-zero status and a message), never produce different output.
// - DIVERGENT: deliberate, documented differences, with sandcast's expected output.
import { LOG_TEXT } from '../fixtures.ts';

export const FIXTURES: Record<string, string> = {
  words: 'banana\nApple\ncherry\napple\nBanana\n_under\n10 apples\n2 pears\n\n  indented\nzeta\nbanana\n',
  nums: '10\n9\n-3\n2.5\n1e3\n+4\n abc\n\n007\n-0\n.5\n1,234\n-1.5e-2\n',
  sizes: '1K\n512\n2M\n1G\n10K\n3\n1.5K\n',
  months: 'Mar 3\nJAN 1\nfeb 2\nDec 9\nfoo 0\n jun 6\n',
  versions: 'file-1.10\nfile-1.2\nfile-1.9\nfile-10\nfile-2\n',
  people: 'id name score\n3 carol 91\n1 alice 88\n2 bob 88\n10 dave 70\n',
  padded: '  b  2\n a 10\n   c 1\nd  x\n',
  csv: 'id,customer,region,amount\n1,alice,west,120.50\n2,bob,east,35.00\n3,carol,west,410.25\n4,alice,west,15.75\n5,dave,north,99.99\n',
  tsv: 'a\tb\tc\n1\t\t3\nx\ty\n',
  log: LOG_TEXT,
  dupes: 'a\na\nb\nA\na\nc  x\nc  x\nd y\ne y\n',
  uni: 'héllo wörld\nnaïve café\n日本語テキスト\n',
  nonl: 'first\nsecond\nlast',
  punct: 'a@b.com foo@bar\nx-y z_w\n@foo bar\nfoo-bar foobar\n',
  mixed: 'Hello World\nhello world\nHELLO\tWORLD\n  trailing  \n\n',
  json: '[{"id":"alice","tags":["vip","beta"],"n":1},{"id":"bob","tags":[],"n":2.5}]\n',
  jsonl: '{"t":"login","u":"alice"}\n{"t":"buy","u":"alice","amt":20}\n{"t":"login","u":"bob"}\n',
  ctl: 'a\tb\x01c\n',
};

export const CASES: string[] = [
  // ---- shell
  'echo a; echo b && echo c || echo d',
  'false || echo recovered; true && echo ok',
  'false | true; echo after',
  'grep ERROR log > errs; wc -l errs',
  'echo one > out; echo two >> out; cat out',
  'echo hi 1> out; cat out',
  'echo hi 1>> out; echo again 1>>out; cat out',
  'grep nope words 2>/dev/null; echo status',
  'cat words | head -3 | tail -1',
  'sort words | uniq -c | sort -rn | head -3',
  'cat < words | head -2',
  'echo "a  b" \'c  d\' e\\ f',
  "echo $'tab\\there' $'nl\\nx' $'\\x41\\101'",
  'echo "quote \\" inside" "back\\\\slash" "dollar \\$"',
  'echo "it\'s" \'say "hi"\'',
  'echo a#b # comment',
  'echo line1 \\\n  continued',
  'wc -l *',
  'cat n*',
  'head -1 [jl]*',
  'grep -c a w?rds',
  'echo nomatch*',
  'cat words | tee copy | wc -l; cat copy | head -2',
  'echo x | tee -a log | head -1; tail -2 log',

  // ---- cat
  'cat words', 'cat -n words', 'cat -n nonl', 'cat nonl', 'cat words nonl', 'cat nonl words',

  // ---- head / tail
  'head words', 'head -3 words', 'head -n 2 words', 'head -n -9 words', 'head -c 10 words', 'head -c -60 words',
  'head -n2 words people', 'head -q -n1 words people', 'head -v -n1 words', 'head -n 2 nonl', 'head -n 5 nonl',
  'head -c 3 uni', 'tail words', 'tail -2 words', 'tail -n +10 words', 'tail -n -3 words', 'tail -c 8 words',
  'tail -c +60 words', 'tail -n1 words people', 'tail -q -n1 words people', 'tail -v -n1 words', 'tail -n 1 nonl',
  'tail -n 2 nonl', 'tail -n +2 nonl', 'tail -n 0 words', 'tail -c 4 uni',

  // ---- cut
  'cut -d, -f2 csv', 'cut -d, -f1,3 csv', 'cut -d, -f2- csv', 'cut -d, -f-2 csv', 'cut -d, --complement -f2 csv',
  'cut -d, -f2,4 --output-delimiter=" | " csv', 'cut -f2 tsv', 'cut -f1,3 tsv', 'cut -d, -f2 words', 'cut -s -d, -f2 words',
  'cut -c1-3 words', 'cut -c2,4 words', 'cut -c3- words', 'cut -b1-2 words', 'cut -c1-2,5- --output-delimiter=: words',
  'cut -d" " -f2 people', 'cut -d, -f1 nonl', 'cut -b1-4 uni',

  // ---- grep
  'grep an words', 'grep -i apple words', 'grep -v an words', 'grep -c an words', 'grep -n an words', 'grep -o an words',
  'grep -w foo punct', 'grep -ow foo punct', 'grep -w @foo punct', 'grep -ow "[a-z]*" punct', 'grep -x banana words',
  'grep -E "an+a" words', 'grep "an\\+a" words', 'grep "a\\{2\\}" dupes', 'grep "^[[:upper:]]" words', 'grep -e apple -e cherry words',
  'grep -o -e an -e ch words', 'grep -o -e nan -e ana words', 'grep -F "a.c" words', 'grep "a.c" punct', 'grep -l an words people log',
  'grep -L an words people log', 'grep -c an words people', 'grep -h an words people', 'grep -H an words', 'grep -m2 an words',
  'grep -A1 ERROR log', 'grep -B1 ERROR log', 'grep -C1 WARN log', 'grep -m1 -A2 ERROR log', 'grep -q an words; echo done',
  'grep zzz words', 'grep -c zzz words', 'grep -iv A words', 'grep -n "" nonl', 'grep last nonl', 'grep "\\<foo\\>" punct',
  'grep -E "\\bfoo\\b" punct', 'grep -E "x|z" punct', 'grep "x\\|z" punct', 'egrep "^(a|b)" words', 'fgrep "@" punct',
  'grep -o "[0-9]\\+" log', 'grep -P "\\d+ms" log', 'grep -E "ms=[0-9]{3,}" log', 'grep -ic hello mixed', 'grep "" mixed',
  'grep -x "" mixed', 'grep -o . nonl', 'grep -n -C1 apple words', 'grep -v -c x mixed', 'printf "%.1f %.0f %.0f %.2e\\n" 0.25 2.5 3.5 1.125', 'printf "%.1f\\n" 0.35',

  // ---- sort
  'sort words', 'sort -r words', 'sort -f words', 'sort -u words', 'sort -fu words', 'sort -n nums', 'sort -g nums',
  'sort -rn nums', 'sort -h sizes', 'sort -rh sizes', 'sort -M months', 'sort -Mr months', 'sort -V versions', 'sort -d punct',
  'sort -i ctl', 'sort -b padded', 'sort -k2 people', 'sort -k3n people', 'sort -k3,3n -k2,2 people', 'sort -k3,3nr -k1,1n people',
  'sort -t, -k4n csv', 'sort -t, -k2,2 -k4,4rn csv', 'sort -t, -k3,3 -u csv', 'sort -k2.2 people', 'sort -k2.2,2.3 people',
  'sort -k1.3,1.3 padded', 'sort -b -k1.2,1.2 padded', 'sort -k1b,1 padded', 'sort -k2,2n padded', 'sort -s -k3,3n people',
  'sort -n -u nums', 'sort nonl', 'sort -k2 -t" " people', 'sort -n -k2 months', 'sort -c words', 'sort -r -k1,1 -k2,2n months',

  // ---- uniq
  'uniq dupes', 'uniq -c dupes', 'uniq -d dupes', 'uniq -u dupes', 'uniq -i dupes', 'uniq -ic dupes', 'uniq -f1 dupes',
  'uniq -s2 dupes', 'uniq -f1 -c dupes', 'uniq nonl', 'sort dupes | uniq -c',

  // ---- wc
  'wc words', 'wc -l words', 'wc -w words', 'wc -c words', 'wc -m uni', 'wc -c uni', 'wc -lw words', 'wc words people',
  'wc -l words people', 'cat words | wc', 'cat words | wc -l', 'cat words | wc -lc', 'wc nonl', 'wc -l nonl', 'wc words - < people',

  // ---- tr
  'cat words | tr a-z A-Z', 'cat words | tr [:lower:] [:upper:]', 'cat words | tr -d aeiou', 'cat dupes | tr -s a',
  'cat mixed | tr -s " "', 'cat words | tr -c "a-z\\n" _', 'cat words | tr -cd "a-z\\n"', 'cat mixed | tr -ds l " "',
  'cat words | tr abc xy', 'cat words | tr -s a-z', 'cat mixed | tr "\\t" ,', 'cat ctl | tr -d "[:cntrl:]"',
  'cat punct | tr -d "[:punct:]"', 'cat words | tr -t abc xy', 'cat mixed | tr -s "[:space:]"', 'cat nonl | tr a-z A-Z',
  'cat ctl | tr "[:print:]" x', 'cat words | tr -s "[:alpha:]" x',

  // ---- sed
  "sed 's/an/AN/' words", "sed 's/an/AN/g' words", "sed 's/an/AN/2' words", "sed 's/an/AN/2g' words", "sed -n 's/an/AN/p' words",
  "sed 's/a/[&]/g' words", "sed 's/\\(a\\)\\(n\\)/\\2\\1/g' words", "sed -E 's/(a)(n)/\\2\\1/g' words", "sed 's/A/x/gi' words",
  "sed 's/[a-z]*/\\U&/' words", "sed 's/\\w\\+/\\u&/g' words", "sed -E 's/(\\w)(\\w*)/\\U\\1\\L\\2/g' mixed",
  "sed 's/.*/\\L&/' mixed", "sed -E 's/(h)(ello)/\\U\\1\\E\\2/I' mixed", "sed 's/o/\\n/' mixed", "sed 's/\\t/<T>/' mixed",
  "sed 's|/|_|g' log", "sed 's#a#b#g' words", "sed -n 2p words", "sed -n '2,4p' words", "sed -n '$p' words", "sed '$d' words",
  "sed 1d words", "sed '2,$d' words", "sed '/an/d' words", "sed '/an/!d' words", "sed -n '/apple/,/zeta/p' words",
  "sed -n '/Apple/,3p' words", "sed -n '0,/an/p' words", "sed '0,/an/s//AN/' words", "sed '/a/s//A/g' words",
  "sed -n '/^b/p' words", "sed '2i\\\ninserted' words", "sed '2a appended' words", "sed '$a end' words",
  "sed '3c changed' words", "sed '2,4c gone' words", "sed = words", "sed -n '$=' words", "sed '3q' words", "sed '3Q' words",
  "sed 'y/abc/xyz/' words", "sed -n 'n;p' words", "sed -e 's/a/1/' -e 's/b/2/' words", "sed 's/a/1/;s/b/2/' words",
  "sed 's/x/X/' nonl", "sed -n p nonl", "sed '$d' nonl", "sed '$a end' nonl", "sed 's/t$/T/' nonl", "sed 2q nonl",
  "sed 's/\\<foo\\>/F/g' punct", "sed -E 's/\\bfoo\\b/F/g' punct", "sed 's/./X/3' uni", "sed 's/a*/x/g' words",
  "sed 's/b*/x/2' words", "sed -n '/an/=' words", "sed '/an/,+1d' words", "sed '1~3d' words",
  "sed 's/[[:digit:]]\\+/N/g' log",

  // ---- echo / printf
  'echo', 'echo -n abc', 'echo -e "a\\tb\\nc"', 'echo -e "x\\cy"', 'echo -e "\\x41\\0102\\e"',
  'echo -E "a\\tb"', 'echo -en "a\\\\b"', 'echo -- -n', 'echo -x', 'echo "-n"', 'echo -ne', 'echo a\\\\b',
  'printf "%s\\n" a b c', 'printf "%s-%s\\n" a b c', 'printf "%d|%5d|%-5d|%05d\\n" 42 42 42 42', 'printf "%.2f %8.3f %-8.1f|\\n" 3.14159 2.5 1',
  'printf "%x %X %o %#x %#o\\n" 255 255 8 255 8', 'printf "%e %E %g %G\\n" 12345.678 0.000123 0.0001 1e20', 'printf "%c%c\\n" hello world',
  'printf "%b\\n" "a\\tb" "c\\nd"', 'printf "%5s|%-5s|%.2s\\n" ab ab abcdef', 'printf "%%|%s\\n" x', 'printf "%+d % d %+.1f\\n" 5 5 2.25',
  'printf "%*d|%-*s|\\n" 4 7 3 x', 'printf "%d\\n" 0x1f 010 "\'A"', 'printf "no newline"', 'printf "%s\\n"', 'printf "%d %s\\n" 1',
  'printf "\\x41\\101\\a" | wc -c', 'printf "%i\\n" -7', 'printf "%d\\n" 3.5', 'printf "%d\\n" abc',
  'printf "%10.4s|\\n" abcdefgh', 'printf "%s %s %s\\n" a b c d e',

  // ---- seq
  'seq 5', 'seq 2 5', 'seq 1 2 9', 'seq 5 -1 1', 'seq 0 0.1 0.5', 'seq 1 0.5 3', 'seq 1 2.50', 'seq 1.0 3', 'seq 0.5 2',
  'seq -s, 4', 'seq -s " " 3', 'seq -w 8 11', 'seq -w 1 0.5 2', 'seq 10 1', 'seq -f "%03g" 3', 'seq -f "n=%.1f" 1 0.5 2',
  'seq 1e2 1e2 3e2', 'seq -3 -1', 'seq 0', 'seq 0 0.05 0.2', 'seq -1 0.25 0',

  // ---- nl
  'nl words', 'nl -ba words', 'nl -bt words', 'nl -bn words', 'nl -b "p^b" words', 'nl -w3 -s: words', 'nl -nln words',
  'nl -nrz words', 'nl -v10 -i5 words', 'nl nonl', 'nl -ba mixed',

  // ---- tac / rev
  'tac words', 'tac nonl', 'tac words nonl', 'rev words', 'rev uni', 'rev nonl',

  // ---- column
  'column -t people', 'column -t -s, csv', 'column -t -s, -o " | " csv', 'column -t padded', 'column -t -s"\t" tsv',
  'column words', 'column -x words', 'seq 30 | column', 'seq 30 | column -x', 'seq 100 | sed s/$/xxxxxxx/ | column',
  'seq 5 | column -c 10', 'column -c 30 words', 'column -t mixed', 'echo "a,,b" | column -t -s,',

  // ---- paste
  'paste words people', 'paste -d, words people', 'paste -s words', 'paste -s -d, words', 'paste -d "\\n" people dupes',
  'paste -d ",;" people dupes words', 'paste -s -d "\\0" people', 'paste -d "\\\\" people dupes', 'cat people | paste - -',
  'cat people | paste -d: - - -', 'paste nonl people',

  // ---- jq (reference jq 1.7; ours 1.8, so only stable behaviour)
  'jq . json', 'jq -c . json', 'jq ".[].id" json', 'jq -r ".[].id" json', 'jq -c ".[] | {id, n}" json', 'jq -s length jsonl',
  'jq -r .u jsonl', 'jq -c "select(.t == \\"login\\")" jsonl', 'jq --arg x 5 -n "\\$x"', 'jq --argjson x 5 -n "\\$x + 1"',
  'jq -S . json', 'jq --tab .[0] json', 'jq -j ".[].id" json', 'jq -r ".[] | [.id, .n] | @csv" json', 'jq -e ".missing" json', 'jq -e ".[0].nope" json', 'jq -e ".[0].id" json',
  'jq -n "[1,2,3] | add"', 'cat jsonl | jq -c .', 'jq -R . words | head -3', 'jq -rR "ascii_upcase" words',

  // ---- ls-free misc: true/false
  'true; false', 'false', 'true',
];

export const REJECTED: string[] = [
  'echo $HOME', 'echo ${x}', 'echo $(cat words)', 'echo `cat words`', 'cat words &', '(cat words)', 'cat <<EOF\nx\nEOF',
  'cat <<< words', 'cat words &> out', 'echo x >&2', 'cat words 2> errs', 'X=1 cat words', 'echo ~', 'echo ~/x',
  'echo {a,b}', 'echo {1..3}', 'echo a{b,c}d', 'if true; then echo y; fi', 'for x in a b; do echo x; done',
  '! false', '[ -n x ]', 'test -n x', 'awk 1 words', 'xargs echo', 'echo x 3> out',
  'sort -R words', 'sort -o out words', 'sed -i s/a/b/ words', 'sed -z s/a/b/ words', 'sed -s p words people',
  "sed '/a/{p;d}' words", "sed N words", "sed 'h;G' words", "sed ':a;s/a//;ta' words", 'grep -z a words', 'grep -f words words',
  'tr "[a*3]" x < words', 'tr "[=a=]" x < words', 'cat words | tr -c ab xy', 'cut -d", " -f1 csv',
  'seq -f "%s" 3', 'printf "%z\\n" 1', 'printf "%q\\n" "a b"', "sed 's/a/b/w out' words", "sed -n l ctl",
  "sed 's/\\(.\\)\\1/<&>/' dupes", 'jq --indent 3 . json',
];

/** Deliberate differences: [script, sandcast's stdout, why]. */
export const DIVERGENT: [string, string, string][] = [
  ['cut -c1-3 uni', 'hél\nnaï\n日本語\n', 'cut -c counts characters (POSIX intent); GNU cut 9.x counts bytes'],
  ['cut -c2 uni', 'é\na\n本\n', 'cut -c counts characters (POSIX intent); GNU cut 9.x counts bytes'],
  ['cat uni | tr é e', 'hello wörld\nnaïve cafe\n日本語テキスト\n', 'tr works on characters; GNU tr works on bytes'],
];
