var __getOwnPropNames = Object.getOwnPropertyNames;
var __commonJS = (cb, mod) => function __require() {
  return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
};

// lib/semantic-identity.js
var require_semantic_identity = __commonJS({
  "lib/semantic-identity.js"(exports2, module2) {
    var enc = (s) => encodeURIComponent(String(s ?? "unknown"));
    var dec = (s) => decodeURIComponent(s);
    var identifier = (s) => /^[a-z_][a-z0-9_$]*$/.test(String(s)) ? String(s) : '"' + String(s).replace(/"/g, '""') + '"';
    var qualified = (...parts) => parts.map(identifier).join(".");
    var norm = (s) => (String(s || "").match(/"(?:""|[^"])*"|[^"]+/g) || []).map((x) => x.startsWith('"') ? identifier(x.slice(1, -1).replace(/""/g, '"')) : x.replace(/\s+/g, "").toLowerCase()).join("");
    var signature = (m) => `${m.name}(${(m.params || []).map((p) => String(p.type || "?").replace(/\s+/g, "")).join(",")})`;
    function code(repo, revision2, symbol) {
      return `code:${enc(repo)}@${enc(revision2 || "unknown")}:${symbol}`;
    }
    function parseCode(id) {
      const m = String(id).match(/^code:([^@]+)@([^:]+):(.+)$/);
      return m ? { repo: dec(m[1]), revision: dec(m[2]), symbol: m[3] } : null;
    }
    function pg(kind, env, db, object) {
      return `${kind}:${enc(env)}:${enc(db)}:${norm(object)}`;
    }
    function parsePg(id) {
      const m = String(id).match(/^(table|column|pgfn):([^:]+):([^:]+):(.+)$/);
      return m ? { kind: m[1], env: dec(m[2]), db: dec(m[3]), object: m[4] } : null;
    }
    var revision = (idx) => idx?.workspace || idx?.key?.startsWith("work/") ? `${idx?.sha || "unknown"}+work:${idx?.sourceDigest || idx?.builtAt || "unknown"}` : idx?.revisionKey ? `${idx.sha}+source:${idx.sourceDigest}` : idx?.sha || "unknown";
    module2.exports = { protocol: "dt.identity/v1", code, parseCode, pg, parsePg, signature, norm, revision, identifier, qualified };
  }
});

// lib/passport/extract.js
var require_extract = __commonJS({
  "lib/passport/extract.js"(exports2, module2) {
    var fs = require("fs");
    var path = require("path");
    var SKIP_DIRS = /* @__PURE__ */ new Set([".git", "target", "build", "node_modules", ".gradle", ".idea", "out", "bin", ".mvn", "dist"]);
    var EXT = /\.(java|kt|kts|groovy|ya?ml|properties|xml|sql|gradle|toml)$/;
    var MAX_FILE = 1 << 20;
    function walk(root) {
      const out = [];
      (function rec(dir) {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          if (e.isDirectory()) {
            if (SKIP_DIRS.has(e.name) || e.name.startsWith(".")) continue;
            const rel = path.relative(root, path.join(dir, e.name)).split(path.sep).join("/");
            if (/(^|\/)src\/(test|it|integrationTest)(\/|$)/.test(rel)) continue;
            rec(path.join(dir, e.name));
          } else if (EXT.test(e.name)) {
            const full = path.join(dir, e.name);
            const st = fs.statSync(full);
            if (st.size <= MAX_FILE) out.push({ path: path.relative(root, full).split(path.sep).join("/"), text: fs.readFileSync(full, "utf8") });
          }
        }
      })(root);
      return out;
    }
    var lineCache = /* @__PURE__ */ new Map();
    var lineAt = (text, idx) => {
      let nl = lineCache.get(text);
      if (!nl) {
        nl = [];
        for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 10) nl.push(i);
        lineCache.set(text, nl);
        if (lineCache.size > 64) lineCache.delete(lineCache.keys().next().value);
      }
      let lo = 0, hi = nl.length;
      while (lo < hi) {
        const m = lo + hi >> 1;
        if (nl[m] < idx) lo = m + 1;
        else hi = m;
      }
      return lo + 1;
    };
    function parseProperties(text) {
      const out = {};
      for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line[0] === "#" || line[0] === "!") continue;
        const m = line.match(/^([^=:\s]+)\s*[=:]\s*(.*)$/);
        if (m) out[m[1]] = m[2].trim();
      }
      return out;
    }
    var unquote = (v) => {
      v = v.trim();
      return /^(['"]).*\1$/.test(v) ? v.slice(1, -1) : v;
    };
    function stripYamlComment(v) {
      let q = null;
      for (let i = 0; i < v.length; i++) {
        const c = v[i];
        if (q) {
          if (c === q) q = null;
          continue;
        }
        if (c === '"' || c === "'") q = c;
        else if (c === "#" && (i === 0 || /\s/.test(v[i - 1]))) return v.slice(0, i).trimEnd();
      }
      return v;
    }
    function parseYaml(text) {
      const docs = [];
      for (const doc of text.split(/^---\s*$/m)) {
        const flat = {};
        const stack = [{ indent: -1, key: "" }];
        const listIdx = {};
        let block = null;
        for (const raw of doc.split(/\r?\n/)) {
          if (block) {
            const ind = raw.match(/^ */)[0].length;
            if (raw.trim() === "" || ind > block.indent) {
              flat[block.key] = (flat[block.key] ? flat[block.key] + "\n" : "") + raw.trim();
              continue;
            }
            block = null;
          }
          if (!raw.trim() || raw.trim().startsWith("#")) continue;
          const indent = raw.match(/^ */)[0].length;
          let line = stripYamlComment(raw.trim());
          while (stack.length > 1 && stack[stack.length - 1].indent >= indent && !(line.startsWith("- ") && stack[stack.length - 1].indent === indent && stack[stack.length - 1].list)) stack.pop();
          const parent = stack[stack.length - 1].key;
          if (line.startsWith("- ") || line === "-") {
            const i = listIdx[parent] = (listIdx[parent] ?? -1) + 1;
            const item = line.slice(1).trim();
            const key2 = `${parent}[${i}]`;
            const kv = item.match(/^([^:]+?):\s*(.*)$/);
            if (kv && !/^["']/.test(item)) {
              stack.push({ indent, key: key2, list: true });
              if (kv[2]) flat[`${key2}.${kv[1].trim()}`] = unquote(kv[2]);
              else stack.push({ indent: indent + 2, key: `${key2}.${kv[1].trim()}` });
            } else flat[key2] = unquote(item);
            continue;
          }
          const m = line.match(/^(["']?)([^"':]+?)\1\s*:(?:\s+(.*)|\s*)$/);
          if (!m) continue;
          const key = parent ? `${parent}.${m[2].trim()}` : m[2].trim();
          const val = m[3];
          if (val === void 0 || val === "") stack.push({ indent, key });
          else if (/^[|>][-+]?$/.test(val)) block = { key, indent };
          else if (/^\[.*\]$/.test(val)) val.slice(1, -1).split(",").map((s) => unquote(s)).filter(Boolean).forEach((v, i) => {
            flat[`${key}[${i}]`] = v;
          });
          else flat[key] = unquote(val);
        }
        docs.push(flat);
      }
      return docs;
    }
    function loadConfig(files, { profile } = {}) {
      const sources = [];
      for (const f of files) {
        const base = path.basename(f.path);
        const m = base.match(/^(application|bootstrap)(?:-([\w.-]+))?\.(ya?ml|properties)$/);
        if (!m || !/src\/main\/resources|^[^/]*$|config\//.test(f.path)) continue;
        const docs = m[3] === "properties" ? [parseProperties(f.text)] : parseYaml(f.text);
        for (const props of docs) {
          const profile2 = m[2] || props["spring.config.activate.on-profile"] || props["spring.profiles"] || null;
          sources.push({ file: f.path, profile: profile2, props });
        }
      }
      sources.sort((a, b) => (a.profile ? 1 : 0) - (b.profile ? 1 : 0));
      const merged = {};
      const selected = profile === void 0 ? sources : sources.filter((s) => !s.profile || String(s.profile).split(/[ ,|]+/).includes(profile));
      for (const s of selected) for (const [k, v] of Object.entries(s.props)) if (profile !== void 0 || !(k in merged)) merged[k] = v;
      return { sources, merged, profiles: [...new Set(sources.map((s) => s.profile).filter(Boolean))], ...profile !== void 0 ? { selectedProfile: profile, profiled: selected.some((s) => s.profile) } : {} };
    }
    function resolver(merged, unresolved) {
      const relaxed = (k) => merged[k] ?? merged[k.replace(/-([a-z])/g, (_, c) => c.toUpperCase())] ?? merged[k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())];
      const resolve = (s, depth = 0) => {
        if (typeof s !== "string" || depth > 5) return s;
        return s.replace(/\$\{([^}:]+)(?::([^}]*))?\}/g, (all, key, def) => {
          const v = relaxed(key.trim());
          if (v !== void 0) return resolve(String(v), depth + 1);
          if (def !== void 0) return resolve(def, depth + 1);
          unresolved.add(key.trim());
          return all;
        });
      };
      return resolve;
    }
    function stripComments(t) {
      const parts = [];
      let i = 0, from = 0, q = null;
      const blank = (a, b) => t.slice(a, b).replace(/[^\n]/g, " ");
      while (i < t.length) {
        const c = t[i];
        if (q) {
          if (c === "\\") {
            i += 2;
            continue;
          }
          if (c === q || c === "\n") q = null;
          i++;
          continue;
        }
        if (c === '"' && t.startsWith('"""', i)) {
          const e = t.indexOf('"""', i + 3);
          i = e < 0 ? t.length : e + 3;
          continue;
        }
        if (c === '"' || c === "'") {
          q = c;
          i++;
          continue;
        }
        if (c === "/" && t[i + 1] === "/") {
          const e = t.indexOf("\n", i);
          const end = e < 0 ? t.length : e;
          parts.push(t.slice(from, i), blank(i, end));
          i = from = end;
          continue;
        }
        if (c === "/" && t[i + 1] === "*") {
          const e = t.indexOf("*/", i + 2);
          const end = e < 0 ? t.length : e + 2;
          parts.push(t.slice(from, i), blank(i, end));
          i = from = end;
          continue;
        }
        i++;
      }
      parts.push(t.slice(from));
      return parts.join("");
    }
    function balanced(t, idx, open = "(", close = ")") {
      let depth = 0, q = null;
      for (let i = idx; i < t.length; i++) {
        const c = t[i];
        if (q) {
          if (c === "\\") {
            i++;
            continue;
          }
          if (c === q) q = null;
          continue;
        }
        if (c === '"' || c === "'") q = c;
        else if (c === open) depth++;
        else if (c === close && --depth === 0) return { inner: t.slice(idx + 1, i), end: i + 1 };
      }
      return { inner: t.slice(idx + 1), end: t.length };
    }
    function splitTop(s) {
      const parts = [];
      let depth = 0, q = null, cur = "";
      for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (q) {
          cur += c;
          if (c === "\\") {
            cur += s[++i] || "";
            continue;
          }
          if (c === q) q = null;
          continue;
        }
        if (c === '"' || c === "'") {
          q = c;
          cur += c;
          continue;
        }
        if ("({[".includes(c)) depth++;
        if (")}]".includes(c)) depth--;
        if (c === "," && depth === 0) {
          parts.push(cur);
          cur = "";
          continue;
        }
        cur += c;
      }
      if (cur.trim()) parts.push(cur);
      return parts.map((p) => p.trim());
    }
    function annoArgs(inner) {
      const out = {};
      for (const part of splitTop(inner || "")) {
        const m = part.match(/^(\w+)\s*=\s*([\s\S]*)$/);
        const key = m ? m[1] : "value";
        out[key] = parseValue(m ? m[2] : part);
      }
      return out;
    }
    function parseValue(v) {
      v = v.trim();
      if (/^[{[]/.test(v)) return splitTop(v.slice(1, -1)).flatMap(parseValue);
      const lits = [...v.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]);
      if (lits.length && /^("(?:[^"\\]|\\.)*"\s*\+?\s*)+$/.test(v)) return [lits.join("")];
      if (lits.length === 1 && /^"/.test(v)) return [lits[0]];
      return v ? [{ expr: v }] : [];
    }
    function annotations(t, names) {
      const re = new RegExp(`@(${names.join("|")})\\b`, "g");
      const out = [];
      let m;
      while (m = re.exec(t)) {
        let end = m.index + m[0].length, args = {};
        const rest = t.slice(end).match(/^\s*\(/);
        if (rest) {
          const b = balanced(t, end + rest[0].length - 1);
          args = annoArgs(b.inner);
          end = b.end;
        }
        out.push({ name: m[1], args, start: m.index, end });
      }
      return out;
    }
    function methodAfter(t, idx) {
      let s = t.slice(idx, idx + 600);
      for (let guard = 0; guard < 12; guard++) {
        const a = s.match(/^\s*@[\w.]+/);
        if (!a) break;
        let cut = a[0].length;
        const p = s.slice(cut).match(/^\s*\(/);
        if (p) cut += balanced(s, cut + p[0].length - 1).end - cut;
        s = s.slice(cut);
      }
      const kt = s.match(/^\s*(?:(?:public|private|protected|internal|open|override|suspend)\s+)*fun\s+(?:<[^>]*>\s*)?(\w+)\s*\(/);
      if (kt) return kt[1];
      const java = s.match(/^\s*(?:(?:public|protected|private|static|final|default|synchronized|abstract)\s+)*(?:<[^>]*>\s*)?[\w.]+(?:\s*<[^()]*?>)?(?:\[\])?\s+(\w+)\s*\(/);
      return java ? java[1] : null;
    }
    var typeDecl = /(?:^|\s)(?:class|interface|object|enum)\s+(\w+)/g;
    function typeAt(t, idx) {
      let name = null, m;
      typeDecl.lastIndex = 0;
      while ((m = typeDecl.exec(t)) && m.index < idx) name = m[1];
      return name;
    }
    var joinPath = (...ps) => ("/" + ps.filter(Boolean).join("/")).replace(/\/+/g, "/").replace(/(.)\/$/, "$1");
    var HTTP_ANNO = { GetMapping: "GET", PostMapping: "POST", PutMapping: "PUT", DeleteMapping: "DELETE", PatchMapping: "PATCH", RequestMapping: null };
    var MAPPINGS = Object.keys(HTTP_ANNO);
    var snake = (s) => s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
    var SQL_NOT_TABLE = /* @__PURE__ */ new Set(["select", "lateral", "unnest", "generate_series", "dual", "values", "where", "on", "set", "jsonb_array_elements", "json_array_elements", "jsonb_each", "table", "only", "the", "a", "an", "to", "and", "or", "not", "in", "is", "as", "this", "that", "it", "your", "our", "their", "all", "any", "each", "one"]);
    var TABLE_RE = '("?[a-zA-Z_][\\w$]*"?(?:\\s*\\.\\s*"?[a-zA-Z_][\\w$]*"?)?)';
    function sqlRefs(sql) {
      const refs = [];
      const add = (access, re) => {
        for (const m of sql.matchAll(re)) {
          const name = require_semantic_identity().norm(m[1]);
          if (SQL_NOT_TABLE.has(name) || /^\d/.test(name)) continue;
          if (access === "read" && /delete\s+$/i.test(sql.slice(Math.max(0, m.index - 8), m.index))) continue;
          const after = sql.slice(m.index + m[0].length).trimStart();
          refs.push({ table: name, access: after.startsWith("(") && access === "read" ? "function" : access });
        }
      };
      add("read", new RegExp(`\\b(?:from|join)\\s+${TABLE_RE}`, "gi"));
      add("write", new RegExp(`\\binsert\\s+into\\s+${TABLE_RE}`, "gi"));
      add("write", new RegExp(`\\bupdate\\s+${TABLE_RE}\\s+set\\b`, "gi"));
      add("write", new RegExp(`\\bdelete\\s+from\\s+${TABLE_RE}`, "gi"));
      add("write", new RegExp(`\\bmerge\\s+into\\s+${TABLE_RE}`, "gi"));
      add("write", new RegExp(`\\btruncate\\s+(?:table\\s+)?${TABLE_RE}`, "gi"));
      return refs;
    }
    var SQL_NOT_FN = new Set("select from where in exists values any all some as on using and or not case when then else end coalesce nullif greatest least cast count sum min max avg lower upper trim now concat substring position extract array row over filter within lateral unnest into table with returning set join by group order limit offset distinct between like ilike is null interval date timestamp length round abs floor ceil to_char to_date to_timestamp to_number date_trunc date_part string_agg array_agg json_agg jsonb_agg json_build_object jsonb_build_object row_number rank dense_rank lag lead first_value last_value nextval currval setval gen_random_uuid uuid_generate_v4 md5 replace split_part regexp_replace regexp_matches format left right char varchar numeric decimal int integer bigint smallint text jsonb json bool boolean float double real primary key references foreign unique check default index create alter update delete insert merge call perform execute return returns function procedure if raise loop for while begin declare language of do conflict constraint generate_series jsonb_array_elements json_array_elements jsonb_each jsonb_set to_jsonb to_json array_length cardinality mod power sqrt random age make_interval new char_length octet_length chr ascii initcap lpad rpad btrim ltrim rtrim strpos reverse repeat translate encode decode jsonb_extract_path_text jsonb_typeof jsonb_array_length row_to_json array_to_json array_to_string string_to_array bool_and bool_or every percentile_cont percentile_disc mode ntile cume_dist percent_rank nth_value current_setting set_config pg_sleep exp ln log sign trunc width_bucket clock_timestamp statement_timestamp transaction_timestamp timeofday justify_days date_bin isfinite overlaps".split(" "));
    function sqlCalls(sql) {
      const out = /* @__PURE__ */ new Set();
      for (const m of sql.matchAll(/(?<![\w$."'])("?[a-zA-Z_][\w$]*"?(?:\s*\.\s*"?[a-zA-Z_][\w$]*"?)?)\s*\(/g)) {
        const name = require_semantic_identity().norm(m[1]);
        const parts = name.split(".");
        if (SQL_NOT_FN.has(parts[parts.length - 1]) || parts[0] === "pg_catalog") continue;
        if (/\b(into|table|references|exists|index|on|view|type)\s*$/i.test(sql.slice(Math.max(0, m.index - 12), m.index))) continue;
        out.add(name);
      }
      return [...out];
    }
    var looksCall = (s) => /\b(select|call|perform)\s+"?[\w.]+"?\s*\(/i.test(s) || /\{\s*(\?\s*=\s*)?call\s/i.test(s);
    var looksSql = (s) => /\b(select\s[\s\S]*\bfrom|insert\s+into|update\s+\S+\s+set|delete\s+from|merge\s+into|truncate)\b/i.test(s);
    function stringLiterals(t) {
      const out = [];
      const re = /"""([\s\S]*?)"""|"((?:[^"\\\n]|\\.)*)"/g;
      let m, cur = null;
      while (m = re.exec(t)) {
        const val = m[1] !== void 0 ? m[1] : m[2].replace(/\\n/g, "\n").replace(/\\"/g, '"');
        if (cur && /^\s*\+\s*$/.test(t.slice(cur.end, m.index))) {
          cur.value += val;
          cur.end = m.index + m[0].length;
          continue;
        }
        if (cur) out.push(cur);
        cur = { value: val, index: m.index, end: m.index + m[0].length };
      }
      if (cur) out.push(cur);
      return out;
    }
    var tag = (xml, name) => {
      const m = xml.match(new RegExp(`<${name}>\\s*([^<]*?)\\s*</${name}>`));
      return m ? m[1] : null;
    };
    function parsePom(text) {
      const noComments = text.replace(/<!--[\s\S]*?-->/g, "");
      const props = {};
      const propsBlock = noComments.match(/<properties>([\s\S]*?)<\/properties>/);
      if (propsBlock) for (const m of propsBlock[1].matchAll(/<([\w.-]+)>\s*([^<]*?)\s*<\/\1>/g)) props[m[1]] = m[2];
      const parentBlock = noComments.match(/<parent>([\s\S]*?)<\/parent>/);
      const parent = parentBlock ? { groupId: tag(parentBlock[1], "groupId"), artifactId: tag(parentBlock[1], "artifactId"), version: tag(parentBlock[1], "version") } : null;
      const head = noComments.replace(/<parent>[\s\S]*?<\/parent>/, "").replace(/<(dependencies|dependencyManagement|build|profiles|properties|modules|repositories|pluginRepositories|distributionManagement|reporting)>[\s\S]*?<\/\1>/g, "");
      const self = { groupId: tag(head, "groupId") || parent?.groupId, artifactId: tag(head, "artifactId"), version: tag(head, "version") || parent?.version };
      props["project.version"] = self.version;
      props["project.groupId"] = self.groupId;
      if (parent?.version) props["project.parent.version"] = parent.version;
      const res = (v) => v && v.replace(/\$\{([^}]+)\}/g, (a, k) => props[k] ?? a);
      const deps = [];
      for (const m of noComments.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
        const d = m[1];
        deps.push({ groupId: res(tag(d, "groupId")), artifactId: res(tag(d, "artifactId")), version: res(tag(d, "version")), scope: tag(d, "scope") || (tag(d, "type") === "pom" ? "import" : null) });
      }
      return { self, parent, deps, props };
    }
    function gradleVars(text) {
      const out = {};
      const t = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'])\/\/[^\n]*/g, "$1");
      const str = (v) => {
        const m = String(v).trim().match(/^(["'])((?:(?!\1).)*)\1/);
        return m ? m[2] : null;
      };
      const put = (k, raw) => {
        const v = String(raw).trim();
        const map = v.match(/^\[([\s\S]*)\]$/) || v.match(/^mapOf\(([\s\S]*)\)$/);
        if (map) {
          for (const m of map[1].matchAll(/["']?([\w.-]+)["']?\s*(?::|to)\s*(["'][^"']*["'])/g)) out[`${k}.${m[1]}`] = str(m[2]);
          return;
        }
        const s = str(v);
        if (s !== null) out[k] = s;
        else if (/^[\d.]+$/.test(v)) out[k] = v;
        else if (/^[\w.]+$/.test(v)) out[k] = `\${${v}}`;
      };
      for (const m of t.matchAll(/\b(?:project\.)?ext\s*\{/g)) {
        let depth = 1, i = m.index + m[0].length;
        const start = i;
        for (; i < t.length && depth; i++) {
          if (t[i] === "{") depth++;
          else if (t[i] === "}") depth--;
        }
        const body = t.slice(start, i - 1);
        for (const a of body.matchAll(/^\s*(?:set\s*\(\s*["'](\w+)["']\s*,\s*([^)\n]+)\)|(\w+)\s*=\s*(\[[\s\S]*?\]|[^\n]+))/gm)) put(a[1] || a[3], (a[2] || a[4]).replace(/[;,]\s*$/, ""));
      }
      const line = [
        /\b(?:project\.)?ext\.(\w+)\s*=\s*(\[[\s\S]*?\]|[^\n;]+)/g,
        /\bext\s*\[\s*["'](\w+)["']\s*\]\s*=\s*([^\n;]+)/g,
        /\b(?:project\.)?ext\.set\s*\(\s*["'](\w+)["']\s*,\s*([^)\n]+)\)/g,
        /\bextra\s*\[\s*["'](\w+)["']\s*\]\s*=\s*([^\n;]+)/g,
        /\bextra\.set\s*\(\s*["'](\w+)["']\s*,\s*([^)\n]+)\)/g,
        /\bval\s+(\w+)(?:\s*:\s*String)?\s+by\s+extra\s*\(\s*([^)\n]+)\)/g,
        /^\s*(?:def|val|var)\s+(\w+)(?:\s*:\s*String)?\s*=\s*(mapOf\([\s\S]*?\)|\[[\s\S]*?\]|[^\n;]+)/gm
      ];
      for (const re of line) for (const m of t.matchAll(re)) put(m[1], m[2]);
      return out;
    }
    function gradleResolve(v, props) {
      if (v == null) return v;
      let out = String(v);
      for (let i = 0; i < 5 && /\$/.test(out); i++) {
        const next = out.replace(/\$\{([\w.]+)\}|\$([A-Za-z_]\w*(?:\.\w+)*)/g, (a, k1, k2) => {
          const k = k1 || k2;
          if (props[k] !== void 0) return props[k];
          const parts = k.split(".");
          for (let n = parts.length - 1; n > 0; n--) {
            const head = parts.slice(0, n).join(".");
            if (props[head] !== void 0) return props[head] + "." + parts.slice(n).join(".");
          }
          return a;
        });
        if (next === out) break;
        out = next;
      }
      return out;
    }
    function parseGradle(text, props = {}) {
      const deps = [];
      const all = { ...props, ...gradleVars(text) };
      const res = (v) => v ? gradleResolve(v, all) : v;
      const conf = "implementation|api|compile|compileOnly|runtimeOnly|annotationProcessor|kapt|testImplementation";
      const re = new RegExp(`\\b(${conf})\\s*\\(?\\s*(?:(?:platform|enforcedPlatform)\\s*\\(\\s*)?["']([^:"'\\s]+):([^:"'\\s]+)(?::([^"'\\s]+))?["']`, "g");
      for (const m of text.matchAll(re)) if (m[1] !== "testImplementation") deps.push({ groupId: m[2], artifactId: m[3], version: res(m[4]) || null, scope: m[1] });
      const mapRe = new RegExp(`\\b(${conf})\\s*\\(?\\s*group\\s*[:=]\\s*["']([^"']+)["']\\s*,\\s*name\\s*[:=]\\s*["']([^"']+)["'](?:\\s*,\\s*version\\s*[:=]\\s*(["'][^"']*["']|[\\w.]+))?`, "g");
      for (const m of text.matchAll(mapRe)) {
        if (m[1] === "testImplementation") continue;
        const v = m[4] ? /^["']/.test(m[4]) ? m[4].slice(1, -1) : `\${${m[4]}}` : null;
        deps.push({ groupId: m[2], artifactId: m[3], version: res(v) || null, scope: m[1] });
      }
      const group = text.match(/^\s*group\s*=\s*["']([^"']+)["']/m);
      const boot = text.match(/id\s*\(?\s*["']org\.springframework\.boot["']\s*\)?\s*version\s*["']([^"']+)["']/);
      for (const d of deps) if (d.version && /\$/.test(d.version)) d.unresolvedVersion = true;
      return { deps, group: group && group[1], bootVersion: boot && boot[1], vars: all };
    }
    function extract(root, { internalGroups = [], profile, files: providedFiles } = {}) {
      const started = Date.now();
      const files = providedFiles || walk(root);
      const code = files.filter((f) => /\.(java|kt|groovy)$/.test(f.path)).map((f) => ({ ...f, clean: stripComments(f.text) }));
      const unresolved = /* @__PURE__ */ new Set();
      const cfg = loadConfig(files, { profile });
      const resolve = resolver(cfg.merged, unresolved);
      const at = (f, idx) => ({ file: f.path, line: lineAt(f.text, idx) });
      const constants = {};
      const valueFields = {};
      for (const f of code) {
        for (const m of f.clean.matchAll(/\b(?:static\s+final|final\s+static|const\s+val)\s+(?:String\s+)?(\w+)\s*(?::\s*String\s*)?=\s*((?:"(?:[^"\\]|\\.)*"\s*\+?\s*)+)/g)) {
          constants[m[1]] = [...m[2].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((x) => x[1]).join("");
        }
        for (const m of f.clean.matchAll(/@Value\s*\(\s*"([^"]+)"\s*\)\s*(?:(?:private|protected|public|final|lateinit|var|val)\s+)*(?:[\w<>]+\s+)?(\w+)/g)) valueFields[m[2]] = m[1];
      }
      const fromExpr = (x) => {
        if (typeof x === "string") return resolve(x);
        const e = x.expr.trim();
        const spel = e.match(/^"?#\{'?(\$\{[^}]+\})'?(?:\.split\([^)]*\))?\}"?$/);
        if (spel) return resolve(spel[1]);
        const id = e.split(".").pop();
        if (constants[id] !== void 0) return resolve(constants[id]);
        if (valueFields[id] !== void 0) return resolve(valueFields[id]);
        const getter = e.match(/(?:get)?(\w+)\(\)$/);
        if (getter && valueFields[getter[1][0].toLowerCase() + getter[1].slice(1)]) return resolve(valueFields[getter[1][0].toLowerCase() + getter[1].slice(1)]);
        return { unresolved: e };
      };
      const values = (arr) => (arr || []).map(fromExpr).flatMap((v) => typeof v === "string" ? v.split(",").map((s) => s.trim()).filter(Boolean) : [v]);
      const show = (v) => typeof v === "string" ? v : `?${v.unresolved}`;
      const endpoints = [], feign = [], consumes = [], produces = [], tables = [], calls = [], esIndices = [], http = [];
      for (const f of code) {
        const t = f.clean;
        const isController = /@(Rest)?Controller\b/.test(t);
        const feignAnno = annotations(t, ["FeignClient"])[0];
        if (isController || feignAnno) {
          const firstType = t.search(/(?:^|\s)(?:class|interface)\s+\w+/);
          const classMap = annotations(t.slice(0, Math.max(firstType, 0)), ["RequestMapping"])[0];
          const base = classMap ? values(classMap.args.value || classMap.args.path).map(show)[0] || "" : "";
          for (const a of annotations(t, MAPPINGS)) {
            if (a.start < firstType) continue;
            const paths = values(a.args.value || a.args.path).map(show);
            const reqMethods = (a.args.method || []).map((x) => typeof x === "string" ? x : x.expr.split(".").pop());
            const methods = HTTP_ANNO[a.name] ? [HTTP_ANNO[a.name]] : reqMethods.length ? reqMethods : ["ANY"];
            const handler = `${typeAt(t, a.start)}.${methodAfter(t, a.end)}`;
            for (const m of methods) for (const p of paths.length ? paths : [""]) {
              const item = { method: m, path: joinPath(base, p), handler, ...at(f, a.start) };
              if (feignAnno) {
                const fa = feignAnno.args;
                item.client = show(values(fa.name || fa.value || fa.contextId)[0] || "?");
                item.url = fa.url ? show(values(fa.url)[0]) : null;
                item.path = joinPath(fa.path ? show(values(fa.path)[0]) : "", base, p);
                feign.push(item);
              } else endpoints.push(item);
            }
          }
        }
        for (const a of annotations(t, ["KafkaListener"])) {
          const topics = values(a.args.topics || a.args.value);
          const pattern = a.args.topicPattern ? values(a.args.topicPattern).map(show) : [];
          const group = a.args.groupId ? show(values(a.args.groupId)[0]) : a.args.id ? show(values(a.args.id)[0]) : null;
          const handler = `${typeAt(t, a.start)}.${methodAfter(t, a.end) || "(class)"}`;
          for (const tp of topics) consumes.push({ topic: show(tp), group, handler, via: "@KafkaListener", ...at(f, a.start) });
          for (const p of pattern) consumes.push({ topic: p, pattern: true, group, handler, via: "@KafkaListener(topicPattern)", ...at(f, a.start) });
        }
        const kafkaReceivers = /* @__PURE__ */ new Set();
        for (const d of t.matchAll(/\b(?:KafkaTemplate|KafkaOperations|KafkaProducer|ReactiveKafkaProducerTemplate)\s*(?:<[^;{}()]{1,250}>)?\s+([\w$]+)/g)) kafkaReceivers.add(d[1]);
        for (const d of t.matchAll(/\b([\w$]+)\s*:\s*(?:[\w$.]+\.)?(?:KafkaTemplate|KafkaOperations|KafkaProducer|ReactiveKafkaProducerTemplate)\b/g)) kafkaReceivers.add(d[1]);
        for (const m of t.matchAll(/(\w+)\s*\.\s*(send|sendDefault)\s*\(\s*/g)) {
          const recv = m[1];
          if (!kafkaReceivers.has(recv) && (!/kafka|template|producer|publisher|bridge/i.test(recv) || /jms|rabbit|amqp|mail|sms|rest|web|http/i.test(recv))) continue;
          const open = m.index + m[0].length - 1;
          const args = splitTop(balanced(t, t.lastIndexOf("(", open)).inner);
          let first = args[0] || "";
          const pr = first.match(/new\s+ProducerRecord\s*(?:<[^>]*>)?\s*\(([\s\S]*)\)$/);
          if (pr) first = splitTop(pr[1])[0];
          if (m[2] === "sendDefault") {
            produces.push({ topic: "(default topic)", via: `${recv}.sendDefault`, ...at(f, m.index) });
            continue;
          }
          const v = parseValue(first)[0];
          if (v === void 0) continue;
          const topic = show(fromExpr(v));
          if (/bridge/i.test(recv)) {
            const dest = cfg.merged[`spring.cloud.stream.bindings.${topic}.destination`];
            produces.push({ topic: dest ? resolve(dest) : topic, binding: topic, via: "StreamBridge.send", ...at(f, m.index) });
          } else produces.push({ topic, via: `${recv}.${m[2]}`, ...at(f, m.index) });
        }
        const ent = /@Entity\b/.test(t);
        if (ent) {
          const tbl = annotations(t, ["Table"])[0];
          const cls = (t.match(/(?:class|data\s+class)\s+(\w+)/) || [])[1];
          const name = tbl && (tbl.args.name || tbl.args.value) ? show(values(tbl.args.name || tbl.args.value)[0]) : snake(cls || "?");
          const schema = tbl && tbl.args.schema ? show(values(tbl.args.schema)[0]) : null;
          tables.push({ table: (schema ? `${schema}.${name}` : name).toLowerCase(), access: "entity", via: `@Entity ${cls}`, entity: cls, ...at(f, t.indexOf("@Entity")) });
        }
        for (const m of t.matchAll(/interface\s+(\w+)\s*(?:<[^>]*>)?\s*:?\s*(?:extends\s+)?[\w.]*?(Jpa|Crud|PagingAndSorting|ListCrud|ListPagingAndSorting|Reactive\w*|R2dbc|Coroutine\w*)Repository\s*<\s*(\w+)/g)) {
          tables.push({ table: null, entity: m[3], access: "repository", via: `${m[1]} (${m[2]}Repository)`, ...at(f, m.index) });
        }
        for (const s of stringLiterals(t)) {
          const isSql = looksSql(s.value);
          if (!isSql && !looksCall(s.value)) continue;
          const snippet = s.value.replace(/\s+/g, " ").slice(0, 300);
          if (isSql) for (const r of sqlRefs(s.value)) tables.push({ ...r, via: "sql", sql: snippet, ...at(f, s.index) });
          for (const name of sqlCalls(s.value)) calls.push({ name, via: "sql", sql: snippet, ...at(f, s.index) });
        }
        for (const a of annotations(t, ["Procedure", "NamedStoredProcedureQuery"])) {
          const n = a.args.procedureName || a.name === "Procedure" && a.args.value;
          if (n) calls.push({ name: show(values(n)[0]).toLowerCase(), via: `@${a.name}`, explicit: true, ...at(f, a.start) });
        }
        for (const m of t.matchAll(/\.(withProcedureName|withFunctionName|createStoredProcedureQuery)\s*\(\s*"([\w.]+)"/g)) {
          calls.push({ name: m[2].toLowerCase(), via: m[1], explicit: true, ...at(f, m.index) });
        }
        for (const a of annotations(t, ["Document"])) {
          if (a.args.indexName) esIndices.push({ index: show(values(a.args.indexName)[0]), via: "@Document", ...at(f, a.start) });
        }
        for (const m of t.matchAll(/IndexCoordinates\s*\.\s*of\s*\(\s*([^)]+)\)/g)) {
          esIndices.push({ index: show(fromExpr(parseValue(splitTop(m[1])[0])[0] || { expr: m[1] })), via: "IndexCoordinates.of", ...at(f, m.index) });
        }
        for (const s of stringLiterals(t)) {
          const u = s.value.match(/^(https?|lb):\/\/([^/\s"'$]+|\$\{[^}]+\})[^\s"']*$/);
          if (u && !/(w3\.org|xmlns|schema|apache\.org|springframework\.org|example\.com)/i.test(s.value)) http.push({ url: resolve(s.value), target: resolve(u[2]), via: "code", ...at(f, s.index) });
        }
      }
      for (const f of files) {
        const isMigration = /(db\/migration|liquibase|changelog|flyway|migrations?)\//i.test(f.path);
        if (/\.sql$/.test(f.path) || /\.xml$/.test(f.path) && /<mapper\b|<changeSet\b|<databaseChangeLog\b/.test(f.text) || /\.ya?ml$/.test(f.path) && /databaseChangeLog/.test(f.text)) {
          if (isMigration) {
            for (const m of f.text.matchAll(new RegExp(`create\\s+table\\s+(?:if\\s+not\\s+exists\\s+)?${TABLE_RE}`, "gi"))) tables.push({ table: require_semantic_identity().norm(m[1]), access: "owner", via: "migration", ...at(f, m.index) });
            for (const m of f.text.matchAll(/<createTable\b([^>]*)>/g)) {
              const tn = (m[1].match(/tableName="([^"]+)"/) || [])[1];
              const sc = (m[1].match(/schemaName="([^"]+)"/) || [])[1];
              if (tn) tables.push({ table: (sc ? `${sc}.${tn}` : tn).toLowerCase(), access: "owner", via: "liquibase", ...at(f, m.index) });
            }
          } else {
            const via = /\.xml$/.test(f.path) ? "mybatis" : "sql file";
            for (const r of sqlRefs(f.text)) tables.push({ ...r, via, ...at(f, 0) });
            for (const name of sqlCalls(f.text)) calls.push({ name, via, ...at(f, 0) });
          }
        }
      }
      const datasources = [];
      const declaredTopics = [];
      for (const [k, raw] of Object.entries(cfg.merged)) {
        const v = resolve(String(raw));
        const b = k.match(/^spring\.cloud\.stream\.bindings\.([^.]+)\.destination$/);
        if (b) {
          const out = /-out-\d+$|output/i.test(b[1]);
          (out ? produces : consumes).push({ topic: v, binding: b[1], group: out ? void 0 : resolve(cfg.merged[`spring.cloud.stream.bindings.${b[1]}.group`] || "") || null, via: "stream binding", file: "config", line: 0, key: k });
          continue;
        }
        if (/(^|\.)(url|jdbc-url|jdbcUrl)$/.test(k) && /^(jdbc|r2dbc):/.test(v)) {
          const m = v.match(/^(?:jdbc|r2dbc):(\w+):(?:\/\/)?([^/?;]+)\/([^?;]+)/);
          datasources.push({ key: k, kind: m ? m[1] : "unknown", host: m ? m[2] : null, db: m ? m[3] : null, url: v.replace(/password=[^&;]+/gi, "password=***") });
          continue;
        }
        if (/topic/i.test(k) && /^[\w.\-]+$/.test(v) && !/^\d+$/.test(v) && !/(partitions|replicas|replication|retention|count|enabled|size|timeout)/i.test(k)) declaredTopics.push({ key: k, topic: v });
        if (/^(https?|lb):\/\//.test(v)) http.push({ url: v, target: (v.match(/^\w+:\/\/([^/:]+)/) || [])[1], key: k, via: "config", file: "config", line: 0 });
        if (/(index(-|_)?name|\.index)$/i.test(k) && /^[\w.\-*]+$/.test(v)) esIndices.push({ index: v, via: "config", key: k, file: "config", line: 0 });
      }
      const entityTable = Object.fromEntries(tables.filter((t) => t.access === "entity").map((t) => [t.entity, t.table]));
      for (const t of tables) if (t.access === "repository") t.table = entityTable[t.entity] || snake(t.entity);
      const deps = [];
      let self = null, bootVersion = null;
      const gradleProps = {};
      for (const f of files) if (/gradle\.properties$/.test(f.path)) Object.assign(gradleProps, parseProperties(f.text));
      const scripts = files.filter((f) => /(build|settings)\.gradle(\.kts)?$/.test(f.path)).sort((a, b) => a.path.split("/").length - b.path.split("/").length);
      for (const f of scripts) for (const [k, v] of Object.entries(gradleVars(f.text))) if (gradleProps[k] === void 0) gradleProps[k] = v;
      const modules = /* @__PURE__ */ new Set();
      for (const f of files) {
        if (path.basename(f.path) === "pom.xml") {
          const p = parsePom(f.text);
          if (!self || f.path === "pom.xml") self = p.self;
          if (p.self.artifactId) modules.add(`${p.self.groupId}:${p.self.artifactId}`);
          if (p.parent && p.parent.artifactId === "spring-boot-starter-parent") bootVersion = p.parent.version;
          for (const d of p.deps) deps.push({ ...d, from: f.path });
        } else if (/build\.gradle(\.kts)?$/.test(f.path)) {
          const g = parseGradle(f.text, gradleProps);
          if (g.group && !self) self = { groupId: g.group, artifactId: path.basename(root), version: gradleResolve(gradleProps.version, gradleProps) || null };
          bootVersion = bootVersion || g.bootVersion;
          for (const d of g.deps) deps.push({ ...d, from: f.path });
        }
      }
      const ownPrefix = self?.groupId ? self.groupId.split(".").slice(0, 2).join(".") : null;
      const isInternal = (g) => !!g && (internalGroups.length ? internalGroups.some((p) => g === p || g.startsWith(p + ".")) : !!ownPrefix && (g === ownPrefix || g.startsWith(ownPrefix + ".")));
      const seen = /* @__PURE__ */ new Set();
      const dependencies = { internal: [], external: [], modules: [...modules] };
      for (const d of deps) {
        const key = `${d.groupId}:${d.artifactId}`;
        if (!d.groupId || seen.has(key) || modules.has(key)) continue;
        seen.add(key);
        (isInternal(d.groupId) ? dependencies.internal : dependencies.external).push({ groupId: d.groupId, artifactId: d.artifactId, version: d.version, scope: d.scope });
      }
      if (!bootVersion) bootVersion = (deps.find((d) => d.groupId === "org.springframework.boot" && d.version) || {}).version || null;
      return {
        app: {
          name: cfg.merged["spring.application.name"] ? resolve(cfg.merged["spring.application.name"]) : null,
          groupId: self?.groupId || null,
          artifactId: self?.artifactId || null,
          version: self?.version || null,
          springBoot: bootVersion,
          port: cfg.merged["server.port"] ? resolve(String(cfg.merged["server.port"])) : null,
          contextPath: cfg.merged["server.servlet.context-path"] ? resolve(cfg.merged["server.servlet.context-path"]) : null,
          profiles: cfg.profiles
        },
        endpoints,
        feign,
        kafka: { consumes, produces, declared: declaredTopics },
        db: { datasources, tables, calls },
        es: esIndices,
        http,
        dependencies,
        config: { files: [...new Set(cfg.sources.map((s) => s.file))], keys: Object.keys(cfg.merged).length, unresolved: [...unresolved].sort() },
        stats: { files: files.length, sourceFiles: code.length, ms: Date.now() - started }
      };
    }
    module2.exports = { extract, walk, parseYaml, parseProperties, parsePom, parseGradle, gradleVars, gradleResolve, sqlRefs, sqlCalls, stripComments, splitTop, balanced, annoArgs, annotations, methodAfter, stringLiterals, loadConfig, resolver };
  }
});

// lib/codegraph.js
var require_codegraph = __commonJS({
  "lib/codegraph.js"(exports2, module2) {
    var path = require("path");
    var X = require_extract();
    var KEYWORDS = new Set("if for while switch catch return synchronized new super this assert throw try else do case default when in is as fun val var it typeof sizeof yield await".split(" "));
    var STEREO = { RestController: "controller", Controller: "controller", Service: "service", Repository: "repository", Component: "component", Configuration: "configuration", Entity: "entity", FeignClient: "feign", KafkaListener: "listener", Document: "document", Embeddable: "embeddable", MappedSuperclass: "entity", ControllerAdvice: "controller-advice", RestControllerAdvice: "controller-advice", SpringBootApplication: "application", ConfigurationProperties: "properties" };
    var INJECT = /* @__PURE__ */ new Set(["Autowired", "Inject", "Resource", "Value"]);
    var LOMBOK_CTOR = /* @__PURE__ */ new Set(["RequiredArgsConstructor", "AllArgsConstructor"]);
    var BEAN = /* @__PURE__ */ new Set(["controller", "service", "repository", "component", "configuration", "listener", "controller-advice", "application", "feign"]);
    function blankStrings(t) {
      const parts = [];
      let i = 0, from = 0;
      const blank = (a, b) => t.slice(a, b).replace(/[^\n]/g, " ");
      while (i < t.length) {
        const c = t[i];
        if (c === '"' && t.startsWith('"""', i)) {
          const e = t.indexOf('"""', i + 3);
          const end = e < 0 ? t.length : e;
          parts.push(t.slice(from, i + 3), blank(i + 3, end));
          i = from = end;
          if (e >= 0) {
            parts.push('"""');
            i = from = e + 3;
          }
          continue;
        }
        if (c === '"' || c === "'") {
          let j = i + 1;
          while (j < t.length && t[j] !== c && t[j] !== "\n") {
            if (t[j] === "\\") j++;
            j++;
          }
          j = Math.min(j, t.length);
          parts.push(t.slice(from, i + 1), blank(i + 1, j));
          i = from = j;
          if (t[j] === c) i++, parts.push(c), from = i;
          continue;
        }
        i++;
      }
      parts.push(t.slice(from));
      return parts.join("");
    }
    function lineIndex(s) {
      const nl = [];
      for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 10) nl.push(i);
      return (idx) => {
        let lo = 0, hi = nl.length;
        while (lo < hi) {
          const m = lo + hi >> 1;
          if (nl[m] < idx) lo = m + 1;
          else hi = m;
        }
        return lo + 1;
      };
    }
    function closeBrace(s, open) {
      let d = 0;
      for (let i = open; i < s.length; i++) {
        if (s[i] === "{") d++;
        else if (s[i] === "}" && --d === 0) return i;
      }
      return s.length - 1;
    }
    function closeParen(s, open) {
      let d = 0;
      for (let i = open; i < s.length; i++) {
        if (s[i] === "(") d++;
        else if (s[i] === ")" && --d === 0) return i;
      }
      return s.length - 1;
    }
    function stripAnnotations(h) {
      const annos = [];
      let out = "", i = 0;
      while (i < h.length) {
        if (h[i] === "@" && /[A-Za-z]/.test(h[i + 1] || "")) {
          const m = h.slice(i).match(/^@([\w.]+)/);
          annos.push(m[1].split(".").pop());
          i += m[0].length;
          const p = h.slice(i).match(/^\s*\(/);
          if (p) i = closeParen(h, i + p[0].length - 1) + 1;
          continue;
        }
        out += h[i++];
      }
      return { annos, rest: out };
    }
    function splitTop(s) {
      const out = [];
      let d = 0, cur = "";
      for (const c of s || "") {
        if ("(<[{".includes(c)) d++;
        else if (")>]}".includes(c)) d--;
        if (c === "," && d === 0) {
          out.push(cur);
          cur = "";
          continue;
        }
        cur += c;
      }
      if (cur.trim()) out.push(cur);
      return out.map((x) => x.trim());
    }
    function params(text, kt) {
      return splitTop((text || "").replace(/->/g, "  ")).map((p) => {
        const r = stripAnnotations(p).rest.replace(/\b(final|private|protected|public|internal|override|val|var|vararg)\b/g, " ").trim();
        if (!r) return null;
        const value = valueKey(p);
        if (kt) {
          const m2 = r.match(/^([\w$]+)\s*:\s*([^=]+?)\s*(=.*)?$/s);
          return m2 ? { name: m2[1], type: m2[2].trim(), ...value } : null;
        }
        const m = r.match(/^([\s\S]+?)\s*(?:\.\.\.)?\s+([\w$]+)$/);
        return m ? { name: m[2], type: m[1].replace(/\s+/g, " ").trim(), ...value } : null;
      }).filter(Boolean);
    }
    function valueKey(text) {
      const m = String(text || "").match(/@Value\s*\(\s*(?:value\s*=\s*)?"\$\{([^}:"]+)(:[^}"]*)?\}"/);
      return m ? { value: m[1].trim(), ...m[2] !== void 0 ? { valueDefault: true } : {} } : {};
    }
    var baseType = (t) => String(t || "").replace(/<[\s\S]*$/, "").replace(/\[\]|\?|\.\.\./g, "").trim();
    var typeArgs = (t) => {
      const m = String(t || "").match(/<([\s\S]*)>/);
      return m ? splitTop(m[1]).map((x) => baseType(x.replace(/^\?\s*(extends|super)\s+/, ""))) : [];
    };
    var ktComplete = (h) => {
      const t = h.trim();
      return t && !/[,(=.:+\-*/&|?]$|->$/.test(t) && !/^(@[\w.]+(\([^)]*\))?\s*)+$/.test(t);
    };
    function segments(s, from, to, kt) {
      const out = [];
      let depth = 0, paren = 0, seg = from, open = -1;
      for (let i = from; i < to; i++) {
        const c = s[i];
        if (c === "(") paren++;
        else if (c === ")") paren--;
        else if (c === "{") {
          if (depth === 0 && paren === 0) open = i;
          depth++;
        } else if (c === "}") {
          depth--;
          if (depth === 0 && open >= 0 && paren === 0) {
            out.push({ header: s.slice(seg, open), start: seg, open, close: i });
            seg = i + 1;
            open = -1;
            const after = s.slice(i + 1).match(/^\s*;/);
            if (after) {
              i += after[0].length;
              seg = i + 1;
            }
          }
        } else if (depth === 0 && paren === 0 && (c === ";" || kt && c === "\n")) {
          const h = s.slice(seg, i);
          if (c === ";" || ktComplete(h)) {
            if (h.trim()) out.push({ header: h, start: seg, open: -1, close: i });
            seg = i + 1;
          }
        }
      }
      if (s.slice(seg, to).trim()) out.push({ header: s.slice(seg, to), start: seg, open: -1, close: to });
      return out;
    }
    var TYPE_RE = /(?<![\w$.@])(class|interface|enum|record|object|@interface)\s+([A-Za-z_$][\w$]*)/g;
    function parseFile(rel, text, { headers = false } = {}) {
      const kt = /\.kts?$/.test(rel);
      const clean = X.stripComments(text);
      const s = blankStrings(clean);
      const lineOf = lineIndex(s);
      const pkg = (s.match(/^\s*package\s+([\w.]+)/m) || [])[1] || "";
      const imports = {}, wild = [];
      for (const m of s.matchAll(/^\s*import\s+(static\s+)?([\w.]+?)(\.\*)?(?:\s+as\s+(\w+))?\s*;?\s*$/gm)) {
        if (m[3]) {
          if (!m[1]) wild.push(m[2]);
          continue;
        }
        imports[m[4] || m[2].split(".").pop()] = m[1] ? m[2].split(".").slice(0, -1).join(".") : m[2];
      }
      const test = /(^|\/)src\/(test|it|integrationTest|testFixtures)\//.test(rel);
      const types = [];
      for (const m of s.matchAll(TYPE_RE)) {
        if (m[2] === "object" || m[1] === "object" && /companion\s*$/.test(s.slice(Math.max(0, m.index - 12), m.index))) continue;
        let h = m.index;
        while (h > 0 && !";{}".includes(s[h - 1])) h--;
        const { annos, rest } = stripAnnotations(s.slice(h, m.index));
        let j = m.index + m[0].length;
        const g = s.slice(j).match(/^\s*</);
        if (g) {
          let d = 0;
          for (j += g[0].length - 1; j < s.length; j++) {
            if (s[j] === "<") d++;
            else if (s[j] === ">" && --d === 0) {
              j++;
              break;
            }
          }
        }
        let ctor = null;
        const p = s.slice(j).match(/^\s*(?:(?:private|protected|internal|public)\s+)?(?:constructor\s*)?(?:@\w+\s*)*\(/);
        let ctorAt = null;
        if (p) {
          const close = closeParen(s, j + p[0].length - 1);
          ctor = params(clean.slice(j + p[0].length, close), kt);
          ctorAt = [j + p[0].length, close];
          j = close + 1;
        }
        let k = j, supers = "";
        for (; k < s.length; k++) {
          if (s[k] === "{" || s[k] === ";") break;
          if (kt && s[k] === "\n" && ktComplete(supers) && !/^\s*[:,{]/.test(s.slice(k + 1, k + 40)) && supers.trim()) break;
          if (s[k] === "(") {
            const c = closeParen(s, k);
            supers += s.slice(k, c + 1).replace(/[^\n]/g, " ");
            k = c;
            continue;
          }
          supers += s[k];
        }
        const hasBody = s[k] === "{";
        const bodyEnd = hasBody ? closeBrace(s, k) : k;
        const ext = [], impl = [];
        if (kt) {
          for (const part of splitTop(supers.replace(/^\s*:/, ""))) {
            const n = baseType(part.replace(/\(.*$/, "").replace(/\bby\b[\s\S]*$/, ""));
            if (/^[A-Z][\w.]*$/.test(n)) (/\(/.test(part) ? ext : impl).push(n);
          }
        } else {
          const em = supers.match(/\bextends\s+([\s\S]+?)(?=\bimplements\b|$)/);
          const im = supers.match(/\bimplements\s+([\s\S]+)$/);
          if (em) for (const part of splitTop(em[1])) ext.push(baseType(part));
          if (im) for (const part of splitTop(im[1])) impl.push(baseType(part));
        }
        const superArgs = [...supers.matchAll(/<([^{]*)>/g)].flatMap((x) => splitTop(x[1]).map(baseType)).filter((x) => /^[A-Z]/.test(x));
        types.push({
          name: m[2],
          kind: m[1] === "@interface" ? "annotation" : m[1],
          annos,
          mods: rest.trim().split(/\s+/).filter(Boolean),
          start: h,
          nameAt: m.index,
          line: lineOf(m.index),
          endLine: lineOf(bodyEnd),
          body: hasBody ? [k, bodyEnd] : null,
          ctor,
          ctorAt,
          ext,
          impl,
          superArgs
        });
      }
      for (const t of types) {
        const outer = types.filter((o) => o !== t && o.body && o.body[0] < t.nameAt && t.nameAt < o.body[1]).sort((a, b) => b.body[0] - a.body[0])[0];
        t.outer = outer || null;
      }
      const fqn = (t) => t.outer ? `${fqn(t.outer)}.${t.name}` : pkg ? `${pkg}.${t.name}` : t.name;
      const classes = [];
      for (const t of types) {
        const c = {
          id: fqn(t),
          name: t.name,
          pkg,
          file: rel,
          line: t.line,
          endLine: t.endLine,
          kind: t.kind,
          annos: t.annos,
          mods: t.mods,
          role: t.annos.map((a) => STEREO[a]).find(Boolean) || (test ? "test" : null),
          test,
          ext: t.ext,
          impl: t.impl,
          superArgs: t.superArgs,
          fields: [],
          ctorParams: [],
          methods: [],
          uses: /* @__PURE__ */ new Set()
        };
        if (/Repository$/.test(t.name) && t.kind === "interface" && t.ext.some((e) => /Repository$|CrudRepository|JpaRepository/.test(e))) c.role = "repository";
        if (t.ctor) {
          const at = (name) => {
            const i = clean.slice(t.ctorAt[0], t.ctorAt[1]).search(new RegExp(`\\b${name.replace(/\$/g, "\\$")}\\b\\s*(?:[,:=]|$)`));
            return i < 0 ? t.line : lineOf(t.ctorAt[0] + i);
          };
          if (kt || t.kind === "record") for (const p of t.ctor) c.fields.push({ name: p.name, type: p.type, annos: [], final: true, line: at(p.name) });
          c.ctorParams.push(...t.ctor);
        }
        if (t.body) {
          if (headers) c.header = clean.slice(t.start, t.nameAt);
          for (const seg of segments(s, t.body[0] + 1, t.body[1], kt)) {
            const before = c.methods.length;
            member(c, seg, s, clean, lineOf, kt, t.name);
            if (headers && c.methods.length > before) c.methods.at(-1).header = clean.slice(seg.start, seg.start + seg.header.length);
          }
        }
        const lombokCtor = t.annos.some((a) => LOMBOK_CTOR.has(a));
        const bean = BEAN.has(c.role) || t.annos.some((a) => /^(Service|Component|Repository|Controller|RestController|Configuration)$/.test(a));
        for (const f of c.fields) {
          if (f.annos.some((a) => INJECT.has(a)) || bean && (lombokCtor && f.final && !f.static || c.ctorParams.some((p) => p.name === f.name && baseType(p.type) === baseType(f.type)))) f.inject = true;
        }
        c.bean = bean;
        c.lombok = t.annos.filter((a) => /^(Data|Getter|Setter|Builder|Value|RequiredArgsConstructor|AllArgsConstructor|NoArgsConstructor|Slf4j)$/.test(a));
        const accessor = (name, f, implicit) => {
          if (!c.methods.some((m) => m.name === name && !m.params.length)) c.methods.push({ name, params: [], ret: f.type, annos: [], mods: ["public"], line: f.line, startLine: f.line, endLine: f.line, body: null, implicit, field: f.name });
        };
        if (t.kind === "record") for (const f of c.fields.filter((f2) => !f2.static)) accessor(f.name, f, "record-accessor");
        if (c.lombok.some((a) => /^(Data|Getter|Value)$/.test(a))) for (const f of c.fields.filter((f2) => !f2.static)) accessor(`${/^boolean$/.test(f.type) ? "is" : "get"}${f.name[0].toUpperCase()}${f.name.slice(1)}`, f, "lombok-getter");
        classes.push(c);
      }
      return { file: rel, pkg, imports, wild, kt, test, classes, text: s, clean };
    }
    function member(c, seg, s, clean, lineOf, kt, className) {
      const { annos, rest } = stripAnnotations(seg.header);
      const h = rest.trim();
      if (!h || /(?<![\w$.@])(class|interface|enum|record|object)\s+[A-Za-z_$]/.test(h) || /^(companion\s+object|init|static)$/.test(h)) return;
      const words = h.split(/\s+/);
      const mods = words.filter((w) => /^(public|protected|private|internal|static|final|abstract|default|synchronized|override|open|suspend|transient|volatile|native|lateinit|const)$/.test(w));
      let m;
      const block = seg.open >= 0;
      if (kt && (m = h.match(/\bfun\s+(?:<[^>]*>\s*)?(?:[\w.]+\.)?([\w$]+)\s*\(/))) {
        const po = seg.start + seg.header.indexOf("(", seg.header.indexOf(m[0]) + m[0].length - 1);
        const pc = closeParen(s, po);
        const ret = (s.slice(pc + 1, block ? seg.open : seg.close).match(/^\s*:\s*([^={]+)/) || [])[1];
        const at = seg.start + seg.header.indexOf(m[1], seg.header.indexOf("fun"));
        c.methods.push(method(m[1], params(clean.slice(po + 1, pc), true), ret ? ret.trim() : "Unit", annos, mods, seg, lineOf, at, block ? [seg.open, seg.close] : [pc, seg.close]));
        return;
      }
      if (kt && (m = h.match(/\b(val|var)\s+([\w$]+)\s*(?::\s*([^=]+?))?\s*(?:=\s*([\s\S]*))?$/))) {
        let type = m[3] && m[3].trim();
        if (!type && m[4]) {
          const call = m[4].match(/^([A-Z][\w$.]*)\s*[(<]/);
          if (call) type = call[1];
        }
        c.fields.push({ name: m[2], type: type || "?", annos, final: m[1] === "val", static: false, line: lineOf(seg.start + seg.header.indexOf(m[2])), lateinit: mods.includes("lateinit") });
        return;
      }
      if (!kt) {
        const eq = h.indexOf("=");
        m = h.match(/(?:^|[\s>\]])([\w$]+)\s*\(([\s\S]*)\)\s*(?:throws\s+[\w.,\s]+)?\s*(?:default\s+[\s\S]*)?$/);
        if (m && (eq < 0 || eq > h.indexOf(m[1] + "(")) && !/\bnew\s*$/.test(h.slice(0, h.lastIndexOf(m[1], h.indexOf("("))))) {
          const name = m[1];
          if (KEYWORDS.has(name)) return;
          const before = h.slice(0, h.indexOf(name + (h[h.indexOf(name) + name.length] === "(" ? "(" : ""))).trim();
          let ret = before;
          for (let changed = true; changed; ) {
            const r2 = ret.replace(/^\s*(public|protected|private|static|final|abstract|default|synchronized|native|strictfp)\b/, "").replace(/^\s*<[^()]*?>(?=\s)/, "");
            changed = r2 !== ret;
            ret = r2;
          }
          ret = ret.trim();
          const pIdx = seg.start + seg.header.indexOf("(", seg.header.indexOf(name));
          const pc = closeParen(s, pIdx);
          const ps = params(clean.slice(pIdx + 1, pc), false);
          const at = seg.start + seg.header.indexOf(name);
          if (name === className && (!ret || ret === className || mods.includes(ret))) {
            c.ctorParams.push(...ps);
            c.methods.push({ ...method("<init>", ps, "", annos, mods, seg, lineOf, at, block ? [seg.open, seg.close] : null), ctor: true });
            return;
          }
          c.methods.push(method(name, ps, ret, annos, mods, seg, lineOf, at, block ? [seg.open, seg.close] : null));
          return;
        }
        m = h.match(/^((?:(?:public|protected|private|static|final|transient|volatile)\s+)*)([\w$.]+(?:\s*<[\s\S]*>)?(?:\s*\[\])*)\s+([\w$]+)\s*(=[\s\S]*)?$/);
        if (m && !KEYWORDS.has(m[3]) && !/^(return|throw|package|import)$/.test(m[2])) {
          c.fields.push({ name: m[3], type: m[2].replace(/\s+/g, ""), annos, final: /\bfinal\b/.test(m[1]), static: /\bstatic\b/.test(m[1]), line: lineOf(seg.start + seg.header.lastIndexOf(m[3])), ...valueKey(clean.slice(seg.start, seg.close)) });
        }
      }
    }
    function method(name, ps, ret, annos, mods, seg, lineOf, at, body) {
      return { name, params: ps, ret: (ret || "").trim(), annos, mods, line: lineOf(at), startLine: lineOf(seg.start + seg.header.search(/\S/)), endLine: lineOf(seg.close), body };
    }
    function build(root, texts, meta = {}, extracted = null) {
      const files = [];
      for (const [rel, text] of texts) {
        try {
          files.push(parseFile(rel, text));
        } catch (e) {
          files.push({ file: rel, error: e.message, classes: [] });
        }
      }
      const byId = /* @__PURE__ */ new Map(), bySimple = /* @__PURE__ */ new Map();
      for (const f of files) for (const c of f.classes) {
        byId.set(c.id, c);
        (bySimple.get(c.name) || bySimple.set(c.name, []).get(c.name)).push(c.id);
      }
      const edges = [];
      const edge = (from, to, kind, where, arity, types, fromSymbol) => edges.push([from, to, kind, where || "", arity, types, fromSymbol]);
      for (const f of files) {
        const local = new Map(f.classes.map((c) => [c.name, c.id]));
        const resolveType = (name) => {
          const n = baseType(name);
          if (!n || !/^[A-Z_$]/.test(n.split(".").pop())) return null;
          if (n.includes(".")) {
            if (byId.has(n)) return n;
            const [head, ...tail] = n.split(".");
            const h = resolveType(head);
            if (h && byId.has(`${h}.${tail.join(".")}`)) return `${h}.${tail.join(".")}`;
            return /^[a-z]/.test(n) ? `ext:${n}` : null;
          }
          if (local.has(n)) return local.get(n);
          if (f.imports[n]) return byId.has(f.imports[n]) ? f.imports[n] : `ext:${f.imports[n]}`;
          if (f.pkg && byId.has(`${f.pkg}.${n}`)) return `${f.pkg}.${n}`;
          for (const w of f.wild) if (byId.has(`${w}.${n}`)) return `${w}.${n}`;
          const all = bySimple.get(n);
          if (all && all.length === 1) return all[0];
          return null;
        };
        f.resolveType = resolveType;
        for (const c of f.classes) {
          const where = `${f.file}:${c.line}`;
          for (const e of c.ext) {
            const id = resolveType(e);
            if (id) {
              edge(c.id, id, "extends", where);
              c.extIds = [...c.extIds || [], id];
            }
          }
          for (const e of c.impl) {
            const id = resolveType(e);
            if (id) {
              edge(c.id, id, "implements", where);
              c.implIds = [...c.implIds || [], id];
            }
          }
          for (const a of c.superArgs) {
            const id = resolveType(a);
            if (id && byId.has(id)) edge(c.id, id, c.role === "repository" ? "repository" : "uses", where);
          }
          for (const fl of c.fields) {
            fl.typeId = resolveType(fl.type);
            for (const t of [fl.typeId, ...typeArgs(fl.type).map(resolveType)]) if (t) edge(c.id, t, fl.inject ? "injects" : "uses", `${f.file}:${fl.line}`);
          }
          for (const p of c.ctorParams) {
            p.typeId = resolveType(p.type);
            if (p.typeId) edge(c.id, p.typeId, c.bean ? "injects" : "uses", where);
          }
          for (const m of c.methods) {
            m.id = `${c.id}#${m.name}`;
            const methodEdge = (from, to, kind, where2, arity, types) => edge(from, to, kind, where2, arity, types, from === m.id ? `${c.id}#${require_semantic_identity().signature(m)}` : void 0);
            methodEdge(m.id, c.id, "member", `${f.file}:${m.line}`);
            for (const p of m.params) {
              p.typeId = resolveType(p.type);
              for (const t of [p.typeId, ...typeArgs(p.type).map(resolveType)]) if (t) methodEdge(m.id, t, "uses", `${f.file}:${m.line}`);
            }
            const r = resolveType(m.ret);
            if (r) methodEdge(m.id, r, "uses", `${f.file}:${m.line}`);
            if (m.body) calls(f, c, m, byId, resolveType, methodEdge);
          }
        }
      }
      for (const c of byId.values()) {
        for (const sup of [...c.implIds || [], ...c.extIds || []]) {
          const sc = byId.get(sup);
          if (!sc) continue;
          for (const m of c.methods) if (sc.methods.some((x) => x.name === m.name)) edge(`${sup}#${m.name}`, m.id, "dispatch", `${c.file}:${m.line}`);
        }
      }
      const declared = new Set(edges.filter((e) => e[2] === "member").map((e) => e[0]));
      for (const e of [...edges]) if (e[2] === "calls" && !declared.has(e[1])) {
        const cls = e[1].split("#")[0];
        if (byId.has(cls)) {
          declared.add(e[1]);
          edge(e[1], cls, "member", "inherited");
        }
      }
      const entityTable = /* @__PURE__ */ new Map();
      for (const f of files) for (const c of f.classes) {
        if (!c.annos.includes("Entity") && !c.annos.includes("MappedSuperclass") && !c.annos.includes("Embeddable")) continue;
        const ann = annoArgsOf(f.clean, c.line, "Table");
        const table = ((ann.schema ? `${ann.schema}.` : "") + (ann.name || snake(c.name))).toLowerCase();
        if (c.annos.includes("Entity")) {
          entityTable.set(c.id, table);
          edge(c.id, `table:${table}`, "entity", `${f.file}:${c.line}`);
        }
        c.table = table;
        for (const fl of c.fields) {
          if (fl.static || fl.annos.includes("Transient")) continue;
          const col = annoArgsOf(f.clean, fl.line, "Column", "JoinColumn").name || snake(fl.name) + (fl.annos.some((a) => /^(ManyToOne|OneToOne)$/.test(a)) ? "_id" : "");
          if (fl.annos.some((a) => /^(OneToMany|ManyToMany)$/.test(a))) continue;
          fl.column = col.toLowerCase();
          edge(`${c.id}.${fl.name}`, `column:${table}.${fl.column}`, "column", `${f.file}:${fl.line}`);
        }
      }
      let passport = null;
      try {
        passport = extracted || X.extract(root);
      } catch (e) {
        passport = { error: e.message };
      }
      const enclosing = memberAt(files);
      const at = (x) => x.file && x.file !== "config" ? enclosing(x.file, x.line) : null;
      const norm = (p) => String(p || "").replace(/\{[^}]*\}/g, "{}").replace(/\/+$/, "") || "/";
      if (passport && !passport.error) {
        for (const e of passport.endpoints || []) {
          const m = at(e);
          if (m) edge(`endpoint:${e.method} ${norm(e.path)}`, m, "handler", `${e.file}:${e.line}`);
        }
        for (const e of passport.feign || []) {
          const m = at(e);
          if (m) edge(m, `endpoint:${e.method} ${norm(e.path)}`, "calls-http", `${e.file}:${e.line}`);
        }
        for (const k of passport.kafka?.consumes || []) {
          const m = at(k);
          if (m && !/^\?/.test(k.topic)) edge(m, `topic:${k.topic}`, "consumes", `${k.file}:${k.line}`);
        }
        for (const k of passport.kafka?.produces || []) {
          const m = at(k);
          if (m && !/^\?|^\(/.test(k.topic)) edge(`topic:${k.topic}`, m, "produced-by", `${k.file}:${k.line}`);
        }
        for (const t of passport.db?.tables || []) {
          if (!t.table || t.access === "entity" || t.access === "repository") continue;
          const m = at(t);
          if (t.access === "function") {
            if (m) edge(m, `pgfn:${t.table}`, "calls", `${t.file}:${t.line}`);
            continue;
          }
          edge(m || `file:${t.file}`, `table:${t.table}`, t.access, `${t.file}:${t.line}`);
        }
        for (const c of passport.db?.calls || []) {
          const m = at(c);
          if (m) edge(m, `pgfn:${c.name}`, "calls", `${c.file}:${c.line}`);
        }
        for (const e of passport.es || []) {
          const m = at(e);
          if (m && !/^\?/.test(e.index)) edge(m, `es:${e.index}`, "es", `${e.file}:${e.line}`);
        }
      }
      const sql = [];
      for (const f of files) for (const c of f.classes) for (const m of c.methods) {
        if (!m.body) continue;
        for (const lit of X.stringLiterals(f.clean.slice(m.body[0], m.body[1] + 1))) {
          if (/\b(select|insert|update|delete|merge|call)\b/i.test(lit.value) && lit.value.length > 12) sql.push({ m: m.id, sql: lit.value.slice(0, 2e3), tables: X.sqlRefs(lit.value).map((r) => r.table.toLowerCase()) });
        }
      }
      const classes = [];
      for (const f of files) for (const c of f.classes) {
        classes.push({
          id: c.id,
          name: c.name,
          file: c.file,
          line: c.line,
          endLine: c.endLine,
          kind: c.kind,
          role: c.role,
          bean: !!c.bean,
          test: c.test,
          annos: c.annos,
          lombok: c.lombok,
          table: c.table,
          ext: c.extIds || [],
          impl: c.implIds || [],
          fields: c.fields.map((x) => ({ name: x.name, type: x.type, typeId: x.typeId || null, annos: x.annos, inject: !!x.inject, final: !!x.final, static: !!x.static, line: x.line, column: x.column, value: x.value, valueDefault: x.valueDefault })),
          ctor: c.ctorParams.map((p) => ({ name: p.name, type: p.type, typeId: p.typeId || null, value: p.value, valueDefault: p.valueDefault })),
          methods: c.methods.map((m) => ({ name: m.name, signature: require_semantic_identity().signature(m), legacyId: `${c.id}#${m.name}`, symbol: `${c.id}#${require_semantic_identity().signature(m)}`, params: m.params.map((p) => ({ name: p.name, type: p.type, typeId: p.typeId || null })), ret: m.ret, annos: m.annos, mods: m.mods, line: m.line, startLine: m.startLine, endLine: m.endLine, ctor: !!m.ctor, abstract: !m.body }))
        });
      }
      return {
        ...meta,
        builtAt: (/* @__PURE__ */ new Date()).toISOString(),
        identityVersion: "dt.identity/v1",
        classes,
        edges: dedupe(edges),
        preciseEdges: edges,
        sql,
        app: passport && !passport.error ? { ...passport.app, dependencies: passport.dependencies } : null,
        errors: files.filter((f) => f.error).map((f) => ({ file: f.file, error: f.error }))
      };
    }
    function calls(f, c, m, byId, resolveType, edge) {
      const body = f.text.slice(m.body[0], m.body[1] + 1);
      const where = `${f.file}:${m.line}`;
      const vars = /* @__PURE__ */ new Map();
      for (const fl of c.fields) vars.set(fl.name, fl.type);
      for (const p of c.ctorParams) if (!vars.has(p.name)) vars.set(p.name, p.type);
      for (const p of m.params) vars.set(p.name, p.type);
      for (const x of body.matchAll(/(?<![\w$.])([A-Z][\w$.]*(?:<[^;(){}=]*?>)?(?:\[\])?)\s+([a-z_$][\w$]*)\s*[=;:,)]/g)) vars.set(x[2], x[1]);
      for (const x of body.matchAll(/\b(?:val|var)\s+([a-z_$][\w$]*)\s*(?::\s*([A-Z][\w$.<>?, ]*?))?\s*=\s*([A-Z][\w$.]*)?/g)) vars.set(x[1], x[2] || x[3] || "?");
      const self = new Set(c.methods.map((x) => x.name));
      const seen = /* @__PURE__ */ new Set();
      const sourceLine = lineIndex(f.clean);
      const once = (to, kind, arity, types, offset = 0) => {
        const k = `${to}|${kind}|${arity}|${JSON.stringify(types)}|${offset}`;
        if (!seen.has(k)) {
          seen.add(k);
          edge(m.id, to, kind, `${f.file}:${sourceLine(m.body[0] + offset)}`, arity, types);
        }
      };
      const argumentsOf = (open) => splitTop(f.clean.slice(m.body[0] + open + 1, m.body[0] + closeParen(body, open)));
      const argTypes = (open) => argumentsOf(open).map((a) => {
        a = a.trim();
        return vars.get(a) || (/^[+-]?\d+[lL]$/.test(a) ? "long" : /^[+-]?\d+$/.test(a) ? "int" : /^"/.test(a) ? "String" : /^(true|false)$/.test(a) ? "boolean" : (a.match(/^new\s+([\w.]+)/) || [])[1] || null);
      });
      const argc = (open) => {
        const inner = body.slice(open + 1, closeParen(body, open));
        return inner.trim() ? splitTop(inner).length : 0;
      };
      const elems = /* @__PURE__ */ new Set();
      for (const t of vars.values()) {
        const em = String(t).match(/^(?:java\.util\.)?(?:List|Set|Collection|Iterable|Optional|ObjectProvider|Provider|Stream|Supplier)\s*<\s*(?:\?\s*extends\s+)?([\w$.]+)/) || String(t).match(/^(?:java\.util\.)?Map\s*<[^,]+,\s*(?:\?\s*extends\s+)?([\w$.]+)/) || String(t).match(/^([\w$.]+)\[\]$/);
        if (em) {
          const id = resolveType(em[1]);
          if (id && byId.has(id)) elems.add(id);
        }
      }
      if (elems.size) {
        for (const x of body.matchAll(/\.\s*([\w$]+)\s*\(/g)) for (const id of elems) if (byId.get(id).methods.some((mm) => mm.name === x[1])) once(`${id}#${x[1]}`, "calls", argc(x.index + x[0].length - 1));
      }
      for (const x of body.matchAll(/(?<![\w$])([\w$]+)\s*(?:\?\.|\.|::)\s*([\w$]+)\s*(\(|\{)?/g)) {
        const [, recv, name, paren] = x;
        if (recv === "this" || recv === "super") {
          if (paren && self.has(name)) once(`${c.id}#${name}`, "calls", argc(x.index + x[0].length - 1), argTypes(x.index + x[0].length - 1), x.index);
          continue;
        }
        const t = vars.has(recv) ? vars.get(recv) : /^[A-Z]/.test(recv) ? recv : null;
        if (!t) continue;
        const id = resolveType(t);
        if (!id) continue;
        if (paren || x[0].includes("::")) once(`${id}#${name}`, "calls", paren === "(" ? argc(x.index + x[0].length - 1) : void 0, paren === "(" ? argTypes(x.index + x[0].length - 1) : void 0, x.index);
        else if (!/^[A-Z]/.test(name) && name !== "class") once(`${id}.${name}`, "reads", void 0, void 0, x.index);
        const g = name.match(/^(get|set|is)([A-Z][\w$]*)$/);
        if (g && byId.has(id)) {
          const fn = g[2][0].toLowerCase() + g[2].slice(1);
          if (byId.get(id).fields.some((fl) => fl.name === fn)) once(`${id}.${fn}`, g[1] === "set" ? "writes" : "reads", void 0, void 0, x.index);
        }
      }
      for (const x of body.matchAll(/(?<![\w$.])([a-z_$][\w$]*)\s*\(/g)) if (self.has(x[1]) && !KEYWORDS.has(x[1])) once(`${c.id}#${x[1]}`, "calls", argc(x.index + x[0].length - 1), argTypes(x.index + x[0].length - 1), x.index);
      for (const x of body.matchAll(/\bnew\s+([A-Z][\w$.]*)\s*(?:<[^>]*>)?\s*(\()?/g)) {
        const id = resolveType(x[1]);
        if (!id) continue;
        once(id, "uses", void 0, void 0, x.index);
        if (x[2]) {
          const close = closeParen(body, x.index + x[0].length - 1);
          const after = body.slice(close + 1).match(/^\s*\.\s*([\w$]+)\s*\(/);
          if (after) once(`${id}#${after[1]}`, "calls");
        }
      }
      for (const x of body.matchAll(/(?<![\w$.])([A-Z][\w$]*)\b/g)) {
        const id = resolveType(x[1]);
        if (id && byId.has(id) && id !== c.id) once(id, "uses", void 0, void 0, x.index);
      }
    }
    function annoArgsOf(clean, line, ...names) {
      const lines = clean.split("\n");
      const before = lines.slice(Math.max(0, line - 8), line).join("\n");
      const cut = Math.max(before.lastIndexOf(";", before.length - lines[line - 1].length - 1), before.lastIndexOf("}", before.length - lines[line - 1].length - 1), before.lastIndexOf("{", before.length - lines[line - 1].length - 1));
      const chunk = before.slice(cut + 1);
      for (const n of names) {
        const re = new RegExp(`@${n}\\s*\\(([^)]*)\\)`, "g");
        let m, last = null;
        while (m = re.exec(chunk)) last = m;
        if (last) {
          const out = {};
          for (const a of last[1].matchAll(/(\w+)\s*=\s*"([^"]*)"/g)) out[a[1]] = a[2];
          const bare = last[1].match(/^\s*"([^"]*)"\s*$/);
          if (bare && !out.name) out.name = bare[1];
          return out;
        }
      }
      return {};
    }
    var snake = (s) => s.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
    function memberAt(files) {
      const by = /* @__PURE__ */ new Map();
      for (const f of files) {
        const ranges = [];
        for (const c of f.classes) {
          ranges.push({ id: c.id, from: c.line, to: c.endLine, size: c.endLine - c.line });
          for (const m of c.methods) ranges.push({ id: `${c.id}#${m.name}`, from: m.startLine, to: m.endLine, size: m.endLine - m.startLine });
        }
        by.set(f.file, ranges);
      }
      return (file, line) => {
        const r = (by.get(file) || []).filter((x) => x.from <= line && line <= x.to).sort((a, b) => a.size - b.size)[0];
        if (r) return r.id;
        const next = (by.get(file) || []).filter((x) => x.id.includes("#") && x.from > line && x.from - line <= 3).sort((a, b) => a.from - b.from)[0];
        return next ? next.id : null;
      };
    }
    function dedupe(edges) {
      const seen = /* @__PURE__ */ new Set();
      return edges.filter((e) => {
        const k = `${e[0]}|${e[1]}|${e[2]}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      });
    }
    module2.exports = { build, parseFile, blankStrings, segments, snake, baseType, annoArgsOf };
  }
});

// lib/semantic-transport.js
var require_semantic_transport = __commonJS({
  "lib/semantic-transport.js"(exports2, module2) {
    var { annotations } = require_extract();
    var verbs = { GetMapping: "GET", PostMapping: "POST", PutMapping: "PUT", PatchMapping: "PATCH", DeleteMapping: "DELETE", RequestMapping: null };
    var names = ["KafkaListener", ...Object.keys(verbs)];
    var kafka = /^(?:KafkaTemplate|KafkaOperations|ReactiveKafkaProducerTemplate|RoutingKafkaTemplate|ReplyingKafkaTemplate)$/;
    var rest = /^(?:RestTemplate|RestOperations|RestClient|WebClient)$/;
    var literal = (x) => typeof x === "string" && !/[#$]\{/.test(x) ? x : void 0;
    var expression = (x) => x?.expr || x;
    var route = (base, path) => ("/" + base + "/" + path).replace(/\/{2,}/g, "/").replace(/\/$/, "") || "/";
    function annotated(code) {
      return annotations(code.replace(/@(?:[\w$]+\.)+/g, "@"), names);
    }
    function entries(a, bases = [""]) {
      const args = a.args;
      if (a.name === "KafkaListener") {
        const topics = args.topics || args.value || [void 0];
        return topics.slice(0, 64).map((t) => ({ portType: "kafka-consume", boundary: {
          topic: literal(t),
          topicExpression: literal(t) ? void 0 : expression(t),
          pattern: expression(args.topicPattern?.[0]),
          group: expression(args.groupId?.[0])
        } }));
      }
      const methods = verbs[a.name] ? [verbs[a.name]] : args.method?.map((x) => expression(x).split(".").pop()) || ["ANY"];
      const paths = args.path || args.value || [""];
      const out = [];
      for (const base of bases) for (const path of paths) for (const method of methods) {
        if (out.length >= 64) return out;
        const known = literal(base) != null && literal(path) != null;
        out.push({ portType: "http-ingress", boundary: {
          method,
          path: known ? route(base, path) : void 0,
          pathExpression: known ? void 0 : [expression(base), expression(path)].filter(Boolean).join("/")
        } });
      }
      return out;
    }
    function collect(facts, file, bytes) {
      if (!file.endsWith(".java")) return;
      const text = bytes.toString();
      if (!/KafkaListener|KafkaTemplate|KafkaOperations|ReactiveKafkaProducerTemplate|Mapping\b|RestTemplate|RestOperations|WebClient|RestClient/.test(text)) return;
      const f = require_codegraph().parseFile(file, text, { headers: true });
      for (const c of f.classes) {
        const prefix = annotated(c.header || "").find((a) => a.name === "RequestMapping")?.args;
        const bases = prefix?.path || prefix?.value || [""];
        const feign = c.annos.includes("FeignClient");
        const fields = c.fields.map((v) => [v.name, v.type?.split("<")[0].split(".").pop()]).filter(([, type]) => kafka.test(type) || rest.test(type));
        const methods = [];
        for (const m of c.methods) {
          const params = m.params.map((v) => [v.name, v.type?.split("<")[0].split(".").pop()]);
          const ports = annotated(m.header || "").filter((a) => m.annos.includes(a.name)).flatMap((a) => entries(a, bases));
          if (ports.length || fields.length || params.some(([, type]) => kafka.test(type) || rest.test(type)))
            methods.push({ name: m.name, start: m.startLine, line: m.line, params, ports });
        }
        if (methods.length || fields.length || feign) facts.push({ file, owner: c.id, fields, methods, feign });
      }
    }
    function outgoing(call, type) {
      const first = call.arguments?.find((a) => a.index === 1)?.code?.trim();
      const quoted = first?.match(/^"([^"\\]*)"$/)?.[1];
      if (kafka.test(type)) {
        const send = ["send", "sendDefault", "sendAndReceive"].includes(call.name);
        const record = first?.match(/^new\s+[\w.]*ProducerRecord\s*(?:<[^>]*>)?\s*\(\s*"([^"]+)"/)?.[1];
        const topic = send && call.name !== "sendDefault" ? literal(quoted ?? record) : void 0;
        return { portType: send ? "kafka-produce" : "kafka-operation", boundary: {
          operation: call.name,
          topic,
          topicExpression: send && !topic && call.name !== "sendDefault" ? first : void 0,
          defaultTopic: call.name === "sendDefault" || void 0
        } };
      }
      if (rest.test(type)) {
        const method = call.name.match(/^(get|post|put|delete|patch|head|options)(?:For\w+)?$/i)?.[1]?.toUpperCase();
        if (method || ["exchange", "execute", "retrieve"].includes(call.name)) {
          const verb = call.arguments?.find((a) => a.index === 2)?.code?.match(/\bHttpMethod\.(GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS)$/)?.[1];
          return { portType: "http-egress", boundary: { method: method || verb, path: literal(quoted) } };
        }
      }
    }
    function enrich(db, put, facts) {
      const classes = new Map(facts.map((c) => [c.file + "#" + c.owner, c])), methods = /* @__PURE__ */ new Map();
      const native = /* @__PURE__ */ new Map();
      const key = (p) => [p.portType, p.call ? "c" + p.call : "m" + p.method].join(":");
      for (const row of db.prepare("select raw from records where type='port'").iterate()) {
        const p = JSON.parse(row.raw);
        if (!/^(kafka|http)-/.test(p.portType) || p.boundary) continue;
        const k = key(p);
        if (!native.has(k)) native.set(k, []);
        native.get(k).push(p);
      }
      const remove = db.prepare("delete from records where type='port' and id=?");
      function replace(k, ports, source) {
        const old = native.get(k) || [];
        for (const p of old) remove.run(String(p.id));
        native.delete(k);
        const seen = /* @__PURE__ */ new Set();
        for (const port of ports) {
          const signature = JSON.stringify(port);
          if (seen.has(signature)) continue;
          seen.add(signature);
          const id = old[seen.size - 1]?.id || "transport:" + k + ":" + seen.size;
          const p = { ...old[0], ...source, ...port, type: "port", id, gaps: old[0]?.gaps || ["Static endpoint only. Deployment and payload binding are unverified."] };
          put.run("port", String(id), "", "", "", p.file, p.line || 0, String(p.method), JSON.stringify(p));
        }
      }
      if (classes.size) for (const row of db.prepare("select raw from records where type='symbol'").iterate()) {
        const m = JSON.parse(row.raw), c = classes.get(m.file + "#" + m.owner);
        if (!c) continue;
        const candidates = c.methods.filter((v) => v.name === m.name && v.start <= m.line && m.line <= v.line);
        const decl = candidates.length === 1 ? candidates[0] : null;
        methods.set(String(m.id), { c, decl });
        if (c.feign) {
          replace("http-ingress:m" + m.id, [], {});
          continue;
        }
        for (const type of ["kafka-consume", "http-ingress"]) {
          const ports = decl?.ports.filter((p) => p.portType === type);
          if (ports?.length) replace(type + ":m" + m.id, ports, { file: m.file, line: m.line, method: m.id, code: m.name });
        }
      }
      const calls = classes.size ? "select raw from records where type='call' and name not like '<%'" : "select raw from records where type='call' and (full_name like '%Kafka%' or full_name like '%Rest%' or full_name like '%WebClient%')";
      for (const row of db.prepare(calls).iterate()) {
        const call = JSON.parse(row.raw), owner = call.methodFullName?.split(":")[0].split(".").at(-2);
        const receiver = (call.arguments?.find((a) => a.index === 0)?.code || call.code?.split("(")[0].split(".").slice(0, -1).join("."))?.trim();
        const local = methods.get(String(call.caller));
        let type = owner;
        if (local && /^(?:this\.)?[\w$]+$/.test(receiver || "") && (!owner || /<|unknown/i.test(owner))) {
          const field = receiver.split(".").pop();
          type = new Map([...local.c.fields, ...receiver.startsWith("this.") ? [] : local.decl?.params || []]).get(field);
        }
        const target = call.targets?.length === 1 ? methods.get(String(call.targets[0])) : null;
        const out = outgoing(call, type);
        const ports = target?.c.feign ? target.decl?.ports.filter((p) => p.portType === "http-ingress").map((p) => ({ ...p, portType: "http-egress" })) : out ? [out] : [];
        if (ports?.length) replace(ports[0].portType + ":c" + call.id, ports, { method: call.caller, call: call.id, file: call.file, line: call.line, code: call.code });
      }
      for (const [k, old] of native) {
        if (old[0].call) continue;
        const ports = old.flatMap((p) => annotated(p.code || "").flatMap((a) => entries(a))).filter((p) => p.portType === old[0].portType);
        if (ports.length) replace(k, ports, {});
      }
    }
    module2.exports = { collect, enrich };
  }
});

// lib/semantic-repository.js
var require_semantic_repository = __commonJS({
  "lib/semantic-repository.js"(exports2, module2) {
    var { parseFile, snake, annoArgsOf } = require_codegraph();
    var { balanced, annoArgs, sqlRefs, sqlCalls, stringLiterals, splitTop } = require_extract();
    var spring = /^(?:Jpa|Crud|ListCrud|PagingAndSorting|ListPagingAndSorting|ReactiveCrud|R2dbc)Repository$/;
    function collect(facts, file, bytes) {
      if (!file.endsWith(".java")) return;
      const text = bytes.toString();
      if (!/(?:String\s+\w+\s*=\s*"|Repository\b|@(?:[\w.]+\.)?(?:Entity|Table|Query|NativeQuery|Procedure)\b)/.test(text)) return;
      const f = parseFile(file, text), lines = f.clean.split("\n");
      for (const c of f.classes) {
        const base = { owner: c.id, file, line: c.line };
        const body = lines.slice(c.line - 1, c.endLine).join("\n");
        for (const m of body.matchAll(/\b((?:(?:public|private|protected|static|final)\s+)*)String\s+(\w+)\s*=\s*(?=")/g)) {
          if (c.kind !== "interface" && (!m[1].includes("static") || !m[1].includes("final"))) continue;
          const start = m.index + m[0].length;
          const literal = stringLiterals(body.slice(start, start + 16e3))[0];
          if (!literal || literal.index || !/^\s*;/.test(body.slice(start + literal.end)) || !/^\s*(?:select|insert|update|delete|with|call|merge)\b/i.test(literal.value)) continue;
          facts.push({ ...base, constant: m[2], sql: literal.value.trim(), line: c.line + body.slice(0, m.index).split("\n").length - 1 });
        }
        if (c.annos.includes("Table") || c.annos.includes("Entity")) {
          base.fields = c.fields.filter((x) => !x.static).slice(0, 128).map((field) => {
            const column = field.annos.includes("Column") ? annoArgsOf(f.clean, field.line, "Column").name : void 0;
            return { name: field.name, column, line: field.line, transient: field.annos.includes("Transient") };
          });
          const prefix = lines.slice(0, c.line).join("\n").split(/\bclass\s+/).slice(0, -1).join("class ").split("}").pop();
          const annotation = [...prefix.matchAll(/@(?:[\w.]+\.)?Table\s*\(/g)].pop();
          const args = annotation && annoArgs(balanced(prefix, annotation.index + annotation[0].length - 1)?.inner);
          const table = args?.name?.[0] || args?.value?.[0];
          if (!annotation && c.annos.includes("Entity")) facts.push({ ...base, entity: c.name, table: snake(c.name), naming: "assumed-snake-case" });
          if (typeof table === "string" && /^[\w$]+$/.test(table)) facts.push({ ...base, entity: c.name, table, schema: args.schema?.[0] });
        }
        if (c.kind !== "interface") continue;
        const parent = c.ext.find((e) => (spring.test(e) || e === "Repository") && (!f.imports[e] || f.imports[e].startsWith("org.springframework.data.")));
        const entity = c.superArgs?.[0];
        const queries = [];
        for (const m of c.methods) {
          if (m.body != null || !m.annos.some((a) => ["Query", "NativeQuery", "Procedure", "Modifying"].includes(a))) continue;
          const decl = lines.slice(m.startLine - 1, m.endLine).join("\n");
          const match = /@(?:[\w.]+\.)?(NativeQuery|Query|Procedure)\s*\(/.exec(decl);
          const inner = match && balanced(decl, match.index + match[0].length - 1)?.inner;
          const options = splitTop(inner || "");
          const value = (options.find((x) => /^value\s*=/.test(x)) || options[0] || "").replace(/^value\s*=\s*/, "").trim();
          const literal = stringLiterals(value)[0];
          const query = { name: m.name, start: m.startLine, end: m.endLine };
          query.native = match?.[1] === "NativeQuery" || /\bnativeQuery\s*=\s*true\b/.test(inner);
          if (literal && literal.index === 0 && literal.end === value.length && literal.value.length <= 12e3) query.sql = literal.value.trim();
          else if (/^[\w$]+(?:\.[\w$]+)*$/.test(value)) {
            const parts = value.split(".");
            query.constant = parts.pop();
            const owner = parts.join(".");
            query.constantOwner = owner ? f.imports[owner] || (owner.includes(".") ? owner : [c.pkg, owner].filter(Boolean).join(".")) : c.id;
          }
          if (match?.[1] === "Procedure") {
            const proc = options.find((x) => /^(?:value|procedureName)\s*=/.test(x)) || options[0] || "";
            query.procedure = /^(?:(?:value|procedureName)\s*=\s*)?"([\w$]+(?:\.[\w$]+)?)"$/.exec(proc.trim())?.[1];
            delete query.sql;
          }
          const signature = decl.slice(decl.lastIndexOf(m.name + "("));
          const params = splitTop(balanced(signature, signature.indexOf("("))?.inner || "");
          if (params.length === m.params.length) query.params = m.params.map((p, i) => /@(?:[\w.]+\.)?Param\s*\(\s*(?:value\s*=\s*)?"(\w+)"/.exec(params[i])?.[1] || p.name);
          queries.push(query);
        }
        if (parent || queries.length) facts.push({ ...base, queries, entityType: parent && entity && (f.imports[entity] || entity), pkg: c.pkg });
      }
    }
    function resolver(facts) {
      const entities = facts.filter((f) => f.entity);
      const owners = /* @__PURE__ */ new Map();
      for (const r of facts.filter((f) => f.queries)) {
        const candidates = entities.filter((e) => e.owner === r.entityType || e.owner === (r.pkg ? r.pkg + "." : "") + r.entityType);
        owners.set(r.owner, owners.has(r.owner) ? null : { ...r, mapping: candidates.length === 1 ? candidates[0] : null });
      }
      return (call, target) => {
        const owner = target?.owner || call.methodFullName?.split(":")[0].split(".").slice(0, -1).join(".");
        const r = owners.get(owner);
        if (!r || target && (!target.abstract || target.file !== r.file)) return [];
        const named = r.queries.filter((q) => q.name === call.name);
        const matches = target ? named.filter((q) => target.line >= q.start && target.line <= q.end) : named;
        let query = matches[0];
        const entity = r.mapping;
        if (query?.constant) {
          const declarations = facts.filter((f) => f.owner === query.constantOwner && f.constant === query.constant);
          if (declarations.length === 1) query = { ...query, sql: declarations[0].sql, source: declarations[0] };
        }
        let refs = [], origin = "spring-data-derived";
        if (query?.procedure && target && matches.length === 1) {
          origin = "spring-data-procedure";
          refs = [{ access: "function", table: query.procedure }];
        } else if (named.length) {
          if (matches.length !== 1 || !query.sql || !target) return [];
          origin = query.native ? "native-query" : "declared-query";
          const sql = query.sql.replace(/\bupdate\s+([\w.]+)\s+(?:as\s+)?\w+\s+set\b/i, "update $1 set");
          refs = sqlRefs(sql).filter((ref) => ref.access !== "function").flatMap((ref) => {
            if (!query.native && entity && ref.table === entity.entity.toLowerCase()) return [{ ...ref, table: [entity.schema, entity.table].filter(Boolean).join(".") }];
            if (!query.native && /\b(?:from|join|update)\s+[A-Z]/.test(sql)) return [];
            return [ref];
          });
          if (query.native) refs.push(...sqlCalls(sql).map((table) => ({ table, access: "function" })));
        } else if (entity) {
          const access = /^(save|delete|remove|insert|update)(?:[A-Z]|$)/.test(call.name) ? "write" : /^(find|read|get|query|search|stream|count|exists)(?:[A-Z]|$)/.test(call.name) ? "read" : null;
          if (access) refs = [{ access, table: [entity.schema, entity.table].filter(Boolean).join(".") }];
        }
        return refs.slice(0, 16).map(({ table, access }, index) => {
          const parts = table.split(".");
          return {
            type: "port",
            id: "repository:" + call.id + ":" + index,
            portType: "db-" + access,
            method: call.caller,
            call: call.id,
            file: call.file,
            line: call.line,
            boundary: { [access === "function" ? "function" : "table"]: parts.pop(), schema: parts.pop() },
            repository: { origin, owner, method: call.name, file: r.file, line: query?.start || target?.line || r.line, sql: query?.sql, params: query?.params || target?.parameters?.filter((p) => p.index > 0).sort((a, b) => a.index - b.index).map((p) => p.name), source: query?.source, mapping: query?.native ? void 0 : entity || void 0 }
          };
        });
      };
    }
    module2.exports = { collect, resolver };
  }
});

// lib/semantic-protocol.js
var require_semantic_protocol = __commonJS({
  "lib/semantic-protocol.js"(exports2, module2) {
    var crypto = require("node:crypto");
    var VERSION = "dt.semantic/v1";
    var digest = (value) => crypto.createHash("sha256").update(typeof value === "string" || Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest("hex");
    var ID = /^[a-f0-9]{32,64}-[a-f0-9]{16,32}$/;
    var error = (message, code = "DT_SEMANTIC_INVALID", statusCode = 400) => Object.assign(new Error(message), { code, statusCode });
    function integer(value, fallback, min, max) {
      const n = value == null || value === "" ? fallback : Number(value);
      if (!Number.isSafeInteger(n) || n < min || n > max) throw error(`Expected an integer in ${min}..${max}`);
      return n;
    }
    function relative(value) {
      if (typeof value !== "string" || !value || value.length > 1e3 || /[\\\x00-\x1f]/.test(value) || value.startsWith("/") || value.split("/").some((p) => !p || p === "." || p === "..") || /^[A-Za-z]:/.test(value)) throw error("Source path must be a relative file path");
      return value;
    }
    async function* lines(stream, { maxBytes = 512 * 1048576, maxLineBytes = 3 * 1048576, signal } = {}) {
      const decoder = new TextDecoder("utf-8", { fatal: true });
      let pending = "", bytes = 0;
      for await (const chunk of stream) {
        signal?.throwIfAborted();
        bytes += chunk.length;
        if (bytes > maxBytes) throw error("Semantic stream exceeds its byte budget", "DT_SEMANTIC_LIMIT", 413);
        pending += decoder.decode(chunk, { stream: true });
        let index;
        while ((index = pending.indexOf("\n")) >= 0) {
          const line = pending.slice(0, index);
          pending = pending.slice(index + 1);
          if (Buffer.byteLength(line) > maxLineBytes) throw error("Semantic record exceeds its byte budget", "DT_SEMANTIC_LIMIT", 413);
          if (line.trim()) yield line;
        }
        if (Buffer.byteLength(pending) > maxLineBytes) throw error("Semantic record exceeds its byte budget", "DT_SEMANTIC_LIMIT", 413);
      }
      pending += decoder.decode();
      if (pending.trim()) {
        if (Buffer.byteLength(pending) > maxLineBytes) throw error("Semantic record exceeds its byte budget", "DT_SEMANTIC_LIMIT", 413);
        yield pending;
      }
    }
    module2.exports = { VERSION, ID, digest, integer, relative, lines, error };
  }
});

// lib/semantic-path-context.js
var require_semantic_path_context = __commonJS({
  "lib/semantic-path-context.js"(exports2, module2) {
    var { digest } = require_semantic_protocol();
    var caches = /* @__PURE__ */ new WeakMap();
    var cache = (a) => {
      if (!caches.has(a)) caches.set(a, { hierarchies: /* @__PURE__ */ new Map() });
      return caches.get(a);
    };
    var records = (a, type, method, limit = 401) => a.db.prepare("select raw from records where type=?" + (method === void 0 ? "" : " and method=?") + " order by file,line,id limit ?").all(...method === void 0 ? [type, limit] : [type, String(method), limit]).map((r) => JSON.parse(r.raw));
    function origin(a, r) {
      const s = (a.sources || a.manifest?.sources || []).filter((s2) => s2.prefix && r.file?.startsWith(s2.prefix + "/")).sort((x, y) => y.prefix.length - x.prefix.length)[0];
      return { ...r, analysisId: a.id, repo: s?.repo || r.repo || a.repo, sha: s?.sha || r.sha || a.sha, file: s ? r.file.slice(s.prefix.length + 1) : r.file, locator: { analysisId: a.id, generation: a.id, nodeId: String(r.id) } };
    }
    function hierarchy(a, receiver) {
      const cached = cache(a);
      if (cached.hierarchies.has(receiver)) return cached.hierarchies.get(receiver);
      const all = cached.types || (cached.types = records(a, "type", void 0, 10001)), byName = /* @__PURE__ */ new Map();
      for (const t of all) {
        if (!byName.has(t.fullName)) byName.set(t.fullName, []);
        byName.get(t.fullName).push(t);
      }
      const levels = [], queue = [{ name: receiver, depth: 0 }], seen = /* @__PURE__ */ new Set();
      let incomplete = all.length > 1e4;
      while (queue.length && levels.length < 100) {
        const t = queue.shift();
        if (seen.has(t.name)) continue;
        seen.add(t.name);
        const matches = byName.get(t.name) || [];
        if (matches.length !== 1) {
          if (t.name !== "java.lang.Object") incomplete = true;
          levels.push({ ...t, missing: !matches.length, ambiguous: matches.length > 1 });
          continue;
        }
        const row = matches[0];
        levels.push({ ...t, type: origin(a, row) });
        for (const name of row.inherits || []) if (name !== "java.lang.Object") {
          if (t.depth < 16) queue.push({ name, depth: t.depth + 1 });
          else incomplete = true;
        }
      }
      const result = { levels, incomplete: incomplete || queue.length > 0 };
      if (cached.hierarchies.size < 200) cached.hierarchies.set(receiver, result);
      return result;
    }
    function inherited(graph, selector) {
      const out = [];
      for (const a of graph.byAnalysis.values()) {
        if (selector.analysisId && selector.analysisId !== a.id) continue;
        const h = hierarchy(a, selector.receiver), root = h.levels.find((l) => l.depth === 0);
        if (!root?.type || root.ambiguous) continue;
        if (selector.repo && selector.repo !== root.type.repo) continue;
        const { receiver, repo, sha, ...methodSelector } = selector;
        if (sha && root.type.sha !== sha) continue;
        const methods = graph.selectSymbols(a, methodSelector, 201), nearest = /* @__PURE__ */ new Map();
        if (methods.length > 200) graph.gaps.push({ kind: "inheritance-selector-budget", detail: "More than 200 matching methods; narrow the method signature to avoid incomplete inherited selection", receiver });
        for (const m of methods) {
          const level = h.levels.find((l) => l.name === m.owner);
          if (!level) continue;
          const key = m.methodSignature || m.signature, previous = nearest.get(key);
          if (!previous || level.depth < previous.depth) nearest.set(key, { depth: level.depth, methods: [m] });
          else if (level.depth === previous.depth) previous.methods.push(m);
        }
        for (const v of nearest.values()) for (const m of v.methods) out.push({ ...m, receiverBinding: { receiver, declaredOwner: m.owner, depth: v.depth, ancestry: h.levels.map((l) => ({ name: l.name, depth: l.depth, ...l.type ? { repo: l.type.repo, sha: l.type.sha, file: l.type.file } : { missing: l.missing, ambiguous: l.ambiguous } })), status: "retained-type-inheritance", runtime: "unknown" } });
        if (h.incomplete) graph.gaps.push({ kind: "inheritance-gap", detail: "The receiver hierarchy is incomplete; index the exact internal-library closure with composite:true", receiver });
      }
      if (!out.length) graph.gaps.push({ kind: "inherited-entry-missing", receiver: selector.receiver, detail: "No exact inherited method bound to this receiver. Retain the exact service/library closure and reindex with composite:true." });
      return out;
    }
    function collect(graph, args, from, to) {
      const methods = [], facts = [], gaps = [], queue = [], seen = /* @__PURE__ */ new Set(), excludedMethods = /* @__PURE__ */ new Set();
      let truncated = false;
      const push = (a, m, depth, via) => {
        if (m) queue.push({ a, m, depth, via });
      };
      for (const n of from) {
        const a = graph.byAnalysis.get(n.analysisId);
        if (!a) continue;
        if (n.kind === "method") push(a, n, 0, "selected entry");
        else if (n.kind === "call") {
          const row = a.db.prepare("select method from records where type='call' and id=?").get(n.locator.nodeId);
          push(a, graph.local(a, row?.method), 0, "source call owner");
        } else for (const id of n.handlerCandidates || []) push(a, graph.nodes.get(id), 0, "entry port");
      }
      if (args.from?.kind === "line") for (const a of graph.byAnalysis.values()) {
        const matched = graph.selectSymbols(a, args.from, 201);
        if (matched.length === 1) push(a, matched[0], 0, "line owner");
        else gaps.push({ kind: "context-line-owner", detail: "The line owner is missing or ambiguous; no method context was guessed" });
      }
      const deadline = Date.now() + Math.min(1e4, args.budgetMs || 5e3), receiver = args.from?.receiver || from.find((n) => n.receiverBinding)?.receiverBinding.receiver;
      while (queue.length && methods.length < 40 && Date.now() < deadline) {
        const { a, m, depth, via } = queue.shift(), key = a.id + ":" + m.locator.nodeId;
        if (seen.has(key)) continue;
        seen.add(key);
        const meta = JSON.parse(a.db.prepare("select value from metadata where key='coverage'").get().value);
        if (!meta.meta?.capabilities?.pathContext) {
          gaps.push({ kind: "context-projection-missing", analysisId: a.id, detail: "This retained projection predates path-context facts; reindex to collect lambda bodies, transformations and inheritance" });
          continue;
        }
        methods.push({ ...m, via, depth });
        const append = (r) => {
          if (facts.length >= 600) {
            truncated = true;
            return;
          }
          facts.push({ ...origin(a, r), owner: m.signature, method: m.id, contextVia: via, applicability: "reachable-method source context; applicability to a selected value/CFG path is unproven" });
        };
        const batches = ["guard", "fact", "call"].map((type) => records(a, type, m.locator.nodeId));
        truncated ||= batches.some((rows) => rows.length > 400);
        const local = batches.flatMap((rows) => rows.slice(0, 400)), callbackRoles = /* @__PURE__ */ new Map();
        for (const r of local) if (r.kind === "pipeline-stage") for (const signature of r.lambdaTargets || []) {
          if (!callbackRoles.has(signature)) callbackRoles.set(signature, /* @__PURE__ */ new Set());
          callbackRoles.get(signature).add(`${r.name} callback`);
        }
        for (const r of local) {
          append({ ...r, expression: r.expression || r.code, kind: r.type === "call" ? "call-site" : r.kind === "return" && via === "filter callback" ? "stream-filter-predicate" : r.kind === "return" && m.returnType === "boolean" ? "predicate-return" : r.kind === "return" && /^(map|flatMap)/.test(via) ? "stream-mapping" : r.type === "guard" ? ["FOR", "WHILE", "DO"].includes(r.kind) ? "loop" : r.kind === "IF" ? "conditional" : r.kind : r.kind, status: "source-context", ...r.kind === "return" && (via === "filter callback" || m.returnType === "boolean") ? { predicate: (r.expression || "").replace(/^return\s+|;$/g, ""), outcome: "unknown", assumption: via === "filter callback" ? "Callback predicate source; stream invocation and element acceptance are not proven" : "Helper predicate source; callsite outcome, dominance and feasibility remain unproven" } : {}, ...r.type === "guard" && ["FOR", "WHILE", "DO"].includes(r.kind) ? { iterations: "unknown", assumption: "Loop iterations and exit conditions are not unrolled or proven" } : {}, ...r.kind === "pipeline-stage" ? { stage: r.name, assumption: r.javaStream ? "Stream execution requires a terminal operation; callback invocation, order, exceptions and cardinality are unverified" : "Name-based pipeline candidate; Java stream identity and callback execution remain unverified" } : {} });
          if (r.lambdaTargetsTruncated) truncated = true;
          for (const signature of r.lambdaTargets || []) {
            const targets = graph.selectSymbols(a, { signature }, 21);
            if (targets.length === 1 && depth < 12) push(a, targets[0], depth + 1, callbackRoles.get(signature)?.size === 1 ? [...callbackRoles.get(signature)][0] : "lambda/method reference");
            else gaps.push({ kind: "callback-unresolved", detail: "Callback target is missing, ambiguous or outside the depth budget", signature });
          }
        }
        graph.loadCalls(m);
        for (const edge of graph.adjacency.get(m.id) || []) {
          let target = graph.nodes.get(edge.to);
          if (target?.kind !== "method") continue;
          let targets = [target];
          if (target.abstract) {
            const siblings = (graph.adjacency.get(m.id) || []).filter((e) => e.kind === "virtual-dispatch" && e.evidence?.nodeId === edge.evidence?.nodeId);
            targets = siblings.map((e) => graph.nodes.get(e.to)).filter(Boolean);
            if (!targets.length && !a.capabilities?.callbackBindings) {
              const chain = receiver ? hierarchy(a, receiver) : null;
              const h = chain?.levels.some((l) => l.name === target.owner) ? chain : null;
              const symbols = cache(a).symbols || (cache(a).symbols = records(a, "symbol", void 0, 10001));
              truncated ||= symbols.length > 1e4;
              for (const row of symbols) {
                if (row.name !== target.name || row.abstract || row.signature !== target.methodSignature) continue;
                if (!hierarchy(a, row.owner).levels.some((l) => l.name === target.owner)) continue;
                if (h && !h.levels.some((l) => l.name === row.owner)) {
                  excludedMethods.add(String(row.id));
                  continue;
                }
                targets.push(graph.symbol(a, row));
              }
            }
            append({ id: String(edge.evidence?.nodeId || edge.id), type: "fact", kind: "dispatch", expression: target.signature, repo: edge.evidence?.repo, sha: edge.evidence?.sha, receiver: receiver || null, candidates: targets.map((n) => ({ signature: n.signature, repo: n.repo, file: n.file, line: n.line })), status: "candidate-dispatch", file: edge.evidence?.file, line: edge.evidence?.line });
            gaps.push({ kind: "dispatch-runtime-unknown", detail: "Spring bean selection, proxies and runtime dispatch remain unverified" });
          }
          for (const n of targets) if (depth < 12) push(graph.byAnalysis.get(n.analysisId), n, depth + 1, target.abstract ? "candidate virtual dispatch" : edge.kind);
          else {
            truncated = true;
            gaps.push({ kind: "context-depth-budget", detail: "Reachable body is outside the context depth budget" });
          }
        }
      }
      truncated ||= queue.length > 0 || Date.now() >= deadline;
      if (truncated) gaps.push({ kind: "context-budget", detail: "Context is bounded to 40 bodies, 600 facts and depth 12; additional reachable facts remain unexamined" });
      const constraints = graph.receiverConstraints();
      const bindings = receiver ? constraints.dispatch.flatMap((d) => {
        const selected = [];
        for (const a of graph.byAnalysis.values()) {
          const row = a.db.prepare("select raw from records where type='call' and id=?").get(d.callId);
          if (!row) continue;
          const call = origin(a, JSON.parse(row.raw));
          for (const id of d.targets) {
            const target = graph.local(a, id);
            if (!target || target.abstract) continue;
            selected.push({ call: { kind: "call", repo: call.repo, name: call.name, file: call.file, line: call.line, column: call.column }, target: { kind: "method", signature: target.signature, repo: target.repo }, parameters: target.parameters.filter((p) => p.index > 0).map((p) => ({ index: p.index, name: p.name })), receiver, status: "declared-receiver-positional-binding" });
          }
        }
        return selected;
      }).slice(0, 4) : [];
      const unique = [...new Map(facts.map((f) => [digest([f.analysisId, f.kind, f.id, f.owner, f.expression]), f])).values()];
      return { protocol: "dt.path-context/v1", status: !methods.length ? "unavailable" : truncated ? "bounded" : "collected", methods, facts: unique, gaps, truncated, receiver: receiver || null, complete: !truncated && !gaps.length, bindings, receiverConstraints: receiver ? { ...constraints, status: "declared-receiver-filter", meaning: "Selected receiver narrows retained implicit-this call targets; it does not prove Spring bean wiring" } : null, scope: "Bounded reachable source bodies, including callbacks and candidate dispatch. These facts do not prove invocation, dominance, loop counts, stream execution or path feasibility." };
    }
    function compare(before, after) {
      const projection = (c) => {
        const result = /* @__PURE__ */ new Map();
        for (const m of c?.methods || []) result.set("body:" + JSON.stringify([m.repo, m.file, m.signature]), { kind: "body", repo: m.repo, file: m.file, signature: m.signature, line: m.line, bodyDigest: m.bodyDigest });
        for (const f of c?.facts || []) {
          const key = JSON.stringify([f.repo, f.file, f.owner, f.kind]);
          if (!result.has(key)) result.set(key, []);
          result.get(key).push(f);
        }
        return result;
      }, maps = [projection(before), projection(after)], changes = [];
      const normalized = (v) => Array.isArray(v) ? v.map(({ expression, kind, name, lambdaTargets, candidates, javaStream, textTruncated }) => ({ expression, kind, name, lambdaTargets, candidates: candidates?.map(({ signature, repo }) => ({ signature, repo })), javaStream, textTruncated })) : v && { bodyDigest: v.bodyDigest };
      for (const key of /* @__PURE__ */ new Set([...maps[0].keys(), ...maps[1].keys()])) {
        const a = maps[0].get(key), b = maps[1].get(key);
        if (JSON.stringify(normalized(a)) !== JSON.stringify(normalized(b))) changes.push({ change: !a ? "added" : !b ? "removed" : "changed", before: a, after: b });
      }
      return changes;
    }
    module2.exports = { inherited, collect, compare, hierarchy };
  }
});

// lib/input-domains.js
var require_input_domains = __commonJS({
  "lib/input-domains.js"(exports2, module2) {
    function scalar(values) {
      return { size: BigInt(values.length), at: (i) => values[Number(i)], pick: (random) => random(values.length) };
    }
    function product(parts, assemble) {
      const size = parts.reduce((n, p) => n * p.size, 1n);
      return {
        size,
        at(i) {
          return assemble(parts.map((p) => {
            const value = p.at(i % p.size);
            i /= p.size;
            return value;
          }));
        },
        pick(random) {
          return parts.reduceRight((i, p) => i * p.size + p.pick(random), 0n);
        }
      };
    }
    function choose(n, k) {
      let total = 1n;
      for (let j = 0; j < k; j++) total = total * (n - BigInt(j)) / BigInt(j + 1);
      return total;
    }
    function subset(element, k) {
      const size = choose(element.size, k);
      return {
        size,
        pick: (random) => random(size),
        at(i) {
          const result = [];
          let end = element.size;
          for (let count = k; count; count--) {
            let start = BigInt(count - 1);
            while (end - start > 1n) {
              const mid = (start + end) / 2n;
              if (choose(mid, count) <= i) start = mid;
              else end = mid;
            }
            result.unshift(element.at(start));
            i -= choose(start, count);
            end = start;
          }
          return result;
        }
      };
    }
    function union(parts) {
      const size = parts.reduce((n, p) => n + p.size, 0n);
      return {
        size,
        at(i) {
          for (const p of parts) {
            if (i < p.size) return p.at(i);
            i -= p.size;
          }
        },
        pick(random) {
          const index = Number(random(parts.length));
          return parts.slice(0, index).reduce((i, p) => i + p.size, parts[index].pick(random));
        }
      };
    }
    function collection(element, set, maxSize) {
      const parts = [];
      for (let k = 0; k <= maxSize; k++) {
        if (set && element.size < k) break;
        parts.push(set ? subset(element, k) : product(Array(k).fill(element), (items) => items));
      }
      return union(parts);
    }
    function sample(domain, limit, seed, offset) {
      function random(n) {
        n = BigInt(n);
        let r = 0n;
        for (let m = n; m; m >>= 32n) {
          seed = seed + 1831565813 | 0;
          let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
          t ^= t + Math.imul(t ^ t >>> 7, 61 | t);
          r = r << 32n | BigInt((t ^ t >>> 14) >>> 0);
        }
        return r % n;
      }
      const start = BigInt(offset ?? 0);
      if (start >= domain.size) throw Error("offset must be smaller than combinations (" + domain.size + ")");
      const sampling = offset == null && domain.size > limit;
      const ranks = /* @__PURE__ */ new Set([start]);
      if (sampling) {
        for (let i = 0; i < limit * 8 && ranks.size < limit; i++) ranks.add(domain.pick(random));
      }
      for (let i = start; ranks.size < limit && i < domain.size; i++) ranks.add(i);
      const cases = [];
      let bytes = 0;
      for (const rank of ranks) {
        const tuple = domain.at(rank);
        bytes += Buffer.byteLength(JSON.stringify(tuple)) + 1;
        if (bytes > 1024 * 1024) break;
        cases.push(tuple);
      }
      const next = start + BigInt(cases.length);
      return {
        strategy: sampling ? "sample" : "enumerate",
        ...!sampling && { offset: start.toString(), nextOffset: next < domain.size ? next.toString() : null },
        cases,
        generated: cases.length,
        combinations: domain.size.toString(),
        exhaustive: domain.size === BigInt(cases.length),
        byteLimitReached: cases.length < ranks.size
      };
    }
    module2.exports = { scalar, product, collection, union, sample };
  }
});

// lib/semantic-listing.js
var require_semantic_listing = __commonJS({
  "lib/semantic-listing.js"(exports2, module2) {
    var fs = require("node:fs");
    var path = require("node:path");
    var crypto = require("node:crypto");
    var zlib = require("node:zlib");
    var sourcePath = (dir, file) => path.join(dir, "listing", crypto.createHash("sha256").update(file).digest("hex") + ".gz");
    function retain(dir, file, bytes) {
      const target = sourcePath(dir, file);
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 448 });
      fs.writeFileSync(target, zlib.gzipSync(bytes, { level: 1 }), { mode: 384 });
    }
    function readSource(dir, name) {
      const file = sourcePath(dir, name);
      if (!fs.lstatSync(file).isFile()) throw Error("Expected retained source file");
      return zlib.gunzipSync(fs.readFileSync(file), { maxOutputLength: 2097152 });
    }
    function listing(a, db, ports, locate, allowSource, testing) {
      const get = db.prepare("select raw from records where type='symbol' and id=?");
      const body = db.prepare("select raw from records where method=? and type in ('call','guard','fact') order by line, id limit 501");
      const parents = db.prepare("select c.method from targets t join records c on c.type='call' and c.id=t.call_id where t.target_id=? limit 65");
      const entries = /* @__PURE__ */ new Set(), attached = /* @__PURE__ */ new Map(), pending = /* @__PURE__ */ new Set(), methods = [], files = /* @__PURE__ */ new Map();
      let limited = false, size = 0, used = 0;
      ports.forEach(({ method, detail }, index) => {
        if (!attached.has(method)) attached.set(method, []);
        attached.get(method).push(index);
        if (["http-ingress", "kafka-consume", "scheduled"].includes(detail.type)) entries.add(method);
      });
      for (const id of attached.keys()) pending.add(id);
      for (const id of pending) {
        if (entries.has(id)) continue;
        const incoming = parents.all(id);
        if (incoming.length > 64) limited = true;
        for (const p of incoming.slice(0, 64)) pending.add(p.method);
        if (pending.size >= 512) {
          limited = true;
          break;
        }
      }
      function source(m) {
        if (!allowSource || !m.file || !Number.isInteger(m.line) || !Number.isInteger(m.endLine) || m.line < 1 || m.endLine < m.line) return;
        if (!files.has(m.file)) {
          if (used > 16e6) {
            limited = true;
            return;
          }
          try {
            const text = readSource(a.dir, m.file);
            used += text.length;
            files.set(m.file, text.toString("utf8").split(/\r?\n/));
          } catch {
            files.set(m.file, null);
          }
        }
        const lines = files.get(m.file);
        if (!lines || lines.length < m.endLine) return;
        const slice = lines.slice(m.line - 1, m.endLine);
        if (slice.length > 600 || slice.join("\n").length > 64e3) {
          limited = true;
          return;
        }
        return slice;
      }
      for (const id of pending) {
        if (methods.length >= 512 || size > 18e5) {
          limited = true;
          break;
        }
        const raw = get.get(id);
        if (!raw) {
          limited = true;
          continue;
        }
        const m = JSON.parse(raw.raw), loc = locate(m), lines = source(m), calls = [], fragments = [];
        const records = body.all(id);
        if (records.length > 500) limited = true;
        for (const item of records.slice(0, 500)) {
          const r = JSON.parse(item.raw);
          if (!r.line) continue;
          if (r.type === "call") {
            if (r.targetsTruncated || r.targets?.length > 20) limited = true;
            for (const target of (r.targets || []).slice(0, 20)) {
              if (pending.size >= 1024 && !pending.has(String(target))) {
                limited = true;
                continue;
              }
              pending.add(String(target));
              calls.push({ target: String(target), line: r.line, args: testing ? r.arguments?.filter((a2) => a2.index > 0).map((a2) => ({ index: a2.index, code: a2.code })) : void 0, callback: r.callbackTargets?.includes(target) || void 0 });
            }
          }
          const code = r.expression || r.code;
          if ((!lines || testing) && code) fragments.push({ line: r.line, code: code.slice(0, 1200), kind: r.type === "guard" ? "guard" : r.kind, control: testing && r.type === "guard" ? r.kind : void 0 });
        }
        const method = { ...loc, id, params: testing ? m.parameters?.map((p) => ({ name: p.name, index: p.index })) : void 0, name: m.fullName || m.name, lines, fragments, calls, ports: attached.get(id) || [], entry: entries.has(id) };
        size += Buffer.byteLength(JSON.stringify(method));
        methods.push(method);
      }
      return { methods, limited, excerpts: methods.some((m) => !m.lines) };
    }
    module2.exports = { listing, retain, readSource };
  }
});

// lib/input-types.js
var require_input_types = __commonJS({
  "lib/input-types.js"(exports2, module2) {
    function declarations(a, db, method, params, warnings) {
      const files = /* @__PURE__ */ new Map();
      function read(file) {
        if (!files.has(file)) {
          if (files.size >= 12) return;
          let parsed;
          try {
            const bytes = require_semantic_listing().readSource(a.dir, file);
            if (bytes.length <= 512 * 1024) parsed = require_codegraph().parseFile(file, bytes.toString());
          } catch {
          }
          files.set(file, parsed);
          if (!parsed) warnings.add("Java declaration unavailable for " + file + ". Supply types for missing fields or erased generics.");
        }
        return files.get(file);
      }
      const main = read(method.file);
      const matching = main?.classes.flatMap((c) => c.methods).filter((m) => m.name === method.name && method.line >= m.startLine && method.line <= m.line && m.params.length === params.length && m.params.every((p, i) => p.name === params[i].name));
      const signature = matching?.length === 1 ? matching[0].params : [];
      function lookup(type, context = main) {
        const name = type.split(/[.$]/).pop();
        const qualified = type.includes(".") ? type : context?.imports[name];
        const matches = (c) => qualified ? c.id === qualified.replaceAll("$", ".") : c.name === name;
        const local = context?.classes.filter(matches) || [];
        if (local.length === 1) return { declaration: local[0], context };
        const types = db.prepare("select raw from records where type='type' and name=? limit 33").all(name).map((row) => JSON.parse(row.raw));
        if (types.length > 32) return;
        const exact = types.filter((t) => t.fullName === (qualified || [context?.pkg, name].filter(Boolean).join(".")));
        const candidates = exact.length || qualified ? exact : types;
        if (candidates.length !== 1) return;
        const source = read(candidates[0].file);
        const found = source?.classes.filter(matches);
        if (found?.length === 1) return { declaration: found[0], context: source };
      }
      return { signature, lookup };
    }
    var literal = /^(?:"([^"\\]{0,128})"|'([^'\\]{0,128})'|(-?\d+(?:\.\d+)?)[LlFfDd]?|(\btrue\b|\bfalse\b))/;
    function guardHints(guards, params) {
      const hints = /* @__PURE__ */ new Map();
      function add(path, type, value) {
        if (!hints.has(path)) hints.set(path, { type, values: /* @__PURE__ */ new Set() });
        const h = hints.get(path);
        if (value !== void 0 && h.values.size < 12) h.values.add(value);
      }
      for (const { expression } of guards) {
        const text = expression.slice(0, 2e3).replace(/\.get([A-Z])(\w*)\(\)/g, (_, ch, rest) => "." + ch.toLowerCase() + rest).replace(/\.get\(\d+\)|\[\d+\]/g, "[]").replace(/\(\)/g, "").replaceAll("?.", ".");
        for (const m of text.matchAll(/[A-Za-z_$][\w$]*(?:\[\]|\.[\w$]+)*/g)) {
          let path = m[0];
          const root = path.split(/[.\[]/, 1)[0];
          if (!params.some((p) => root === p.name)) continue;
          const tail = text.slice(m.index + path.length);
          const member = path.match(/\.(contains|includes|has|equals)$/)?.[1];
          const size = path.match(/\.(size|length|isEmpty)$/)?.[1];
          if (size) {
            add(path.slice(0, -size.length - 1), size === "size" ? "Set" : "List");
            continue;
          }
          const op = tail.match(member ? /^\s*\(\s*/ : /^\s*(===?|!==?|<=?|>=?)\s*/);
          if (!op) {
            if (!member && /(?:^|&&|\|\||\()\s*!?\s*$/.test(text.slice(0, m.index)) && /^\s*(?:$|&&|\|\||\))/.test(tail)) add(path, "boolean");
            continue;
          }
          if (member) path = path.slice(0, -member.length - 1);
          if (member && member !== "equals") {
            add(path, member === "has" ? "Set" : "List");
            path += "[]";
          }
          const match = tail.slice(op[0].length).match(literal);
          if (!match) continue;
          if (match[3]) add(path, "Number", Number(match[3]));
          else if (match[4]) add(path, "boolean", match[4] === "true");
          else add(path, "String", match[1] ?? match[2]);
        }
      }
      return hints;
    }
    var integers = /* @__PURE__ */ new Map([
      ["byte", 128],
      ["short", 32768],
      ["int", 2147483648],
      ["integer", 2147483648],
      ["long", 2 ** 53]
    ]);
    function scalarValues(path, kind, hints, override) {
      let defaults, valid;
      if (kind === "boolean") {
        defaults = [false, true];
        valid = (v) => typeof v === "boolean";
      } else if (["string", "char", "character", "charsequence"].includes(kind)) {
        const char = kind === "char" || kind === "character";
        defaults = char ? ["a", " ", "0"] : ["", "a", " ", "\xE9"];
        valid = (v) => typeof v === "string" && (!char || v.length === 1);
      } else if (integers.has(kind) || ["float", "double", "number", "bigdecimal"].includes(kind)) {
        const bound = integers.get(kind);
        defaults = bound ? [0, 1, -1, bound - 1, Math.max(-bound, Number.MIN_SAFE_INTEGER)] : [0, 1, -1, 0.5, -0.5];
        valid = (v) => Number.isFinite(v) && (!bound || Number.isSafeInteger(v) && v >= -bound && v < bound) && (kind !== "float" || Number.isFinite(Math.fround(v)));
        hints = hints.flatMap((v) => typeof v === "number" ? [v, v - 1, v + 1] : []);
      } else return;
      if (override && !override.every(valid)) throw Error("Invalid value for " + path + " (" + kind + ")");
      return [...new Set(override || [...defaults, ...hints].filter(valid))];
    }
    module2.exports = { declarations, guardHints, scalarValues };
  }
});

// lib/semantic-inputs.js
var require_semantic_inputs = __commonJS({
  "lib/semantic-inputs.js"(exports2, module2) {
    var D = require_input_domains();
    var { declarations, guardHints, scalarValues } = require_input_types();
    function generate(a, db, origin, args) {
      const { method, nodeId, types = {}, values = {}, seed = 42, limit = 128, maxSize = 2, includeNulls = false } = args;
      const coverage = JSON.parse(db.prepare("select value from metadata where key='coverage'").get().value);
      const base = { analysis: a.id, language: a.language, projectionTruncated: !!coverage.summary.truncated, gaps: [] };
      const rows = db.prepare("select raw from records where type='symbol' and (name=? or full_name=?) and (? is null or id=?) order by file,line,id limit 21").all(method, method, nodeId ?? null, nodeId ?? null).map((row) => JSON.parse(row.raw));
      function identify(m2) {
        const { repo, sha, file } = origin(a, m2.file);
        return { nodeId: String(m2.id), name: m2.name, fullName: m2.fullName, signature: m2.signature, repo, sha, file, line: m2.line };
      }
      if (rows.length !== 1) return {
        ...base,
        ready: false,
        candidates: rows.slice(0, 20).map(identify),
        candidatesTruncated: rows.length > 20,
        hint: rows.length ? "Repeat with the nodeId of one candidate." : "Check the exact name and analysis with semantic_search."
      };
      const m = rows[0];
      const params = (m.parameters || []).filter((p) => p.index > 0).sort((x, y) => x.index - y.index);
      if (!m.parameters || m.parameters.length >= 100 || params.some((p, i) => !p.name || p.index !== i + 1) || new Set(params.map((p) => p.name)).size !== params.length)
        throw Error("Joern parameter list missing, ambiguous or potentially truncated. Check the retained symbol.");
      const guards = db.prepare("select raw from records where type='guard' and method=? order by line,id limit 65").all(String(m.id)).map((row) => JSON.parse(row.raw));
      const warnings = /* @__PURE__ */ new Set(), unresolved = /* @__PURE__ */ new Set();
      if (guards.length > 64) warnings.add("Used the first 64 Joern guards.");
      if (base.projectionTruncated) warnings.add("Joern projection truncated. Some guards or types may be missing.");
      const hints = guardHints(guards.slice(0, 64), params);
      const java = a.language === "java";
      if (java && !args.listingSource) warnings.add("Source access unavailable. Using Joern types and hints only.");
      const source = java && args.listingSource ? declarations(a, db, m, params, warnings) : null;
      const usedTypes = /* @__PURE__ */ new Set(), usedValues = /* @__PURE__ */ new Set();
      const paths = [.../* @__PURE__ */ new Set([...Object.keys(types), ...Object.keys(values), ...hints.keys()])];
      let nodes = 0, expanded = 0;
      function build(path, declared, context, stack = [], weight = 1) {
        if (++nodes > 128 || (expanded += weight) > 1024 || path.length > 512)
          throw Error("Input shape exceeds the field budget. Reduce maxSize or simplify types.");
        const hint = hints.get(path);
        let type = declared, from = "declaration";
        if (Object.hasOwn(types, path)) {
          usedTypes.add(path);
          type = types[path];
          from = "types";
        } else if (!type || /^(?:any|unknown|object|java.lang.Object|<unknown>|<empty>|<unresolvedNamespace>.*)$/i.test(type)) {
          type = hint?.type;
          from = "guard";
          if (paths.some((p) => p.startsWith(path + "[]"))) type = hint?.type === "Set" ? "Set" : "List";
          else if (paths.some((p) => p.startsWith(path + "."))) type = "Object";
          if (!type && Object.hasOwn(values, path)) {
            type = typeof values[path][0];
            from = "values";
          }
          if (!type && !java) {
            type = "any";
            from = "fallback";
            warnings.add("Unknown JS type at " + path + ". Supply types to replace mixed scalar examples.");
          }
        }
        type = (type || "unknown").trim();
        const meta = { path, type, from };
        const nullable = includeNulls && !(java && /^(boolean|byte|short|int|long|float|double|char)$/.test(type));
        const override = Object.hasOwn(values, path) ? values[path] : void 0;
        const simple = type.split(".").pop().toLowerCase();
        const array = type.endsWith("[]");
        const collection = type.match(/^(?:[\w$.]+\.)?(List|ArrayList|Collection|Iterable|Set|HashSet|LinkedHashSet|Array)(?:<(.+)>)?$/i);
        const scalars = !collection && !array && scalarValues(path, simple, [...hint?.values || []], override);
        let domain;
        if (scalars || !java && simple === "any") {
          if (override) usedValues.add(path);
          meta.kind = "scalar";
          meta.values = scalars || [...new Set(override || [0, 1, -1, "", "a", false, true])];
          domain = D.scalar(meta.values);
        } else if (stack.length >= 6 || java && stack.includes(type)) {
          warnings.add("Stopped recursive or deep input at " + path + " with null.");
          meta.kind = "cutoff";
          domain = D.scalar([null]);
        } else if (array || collection) {
          const set = !array && /set$/i.test(collection[1]);
          const child = build(path + "[]", array ? type.slice(0, -2) : collection[2], context, [...stack, type], weight * Math.max(1, maxSize));
          meta.kind = set ? "set" : "list";
          meta.element = child.meta;
          domain = D.collection(child.domain, set, maxSize);
        } else {
          const found = source?.lookup(type, context);
          let fields = found?.declaration.fields.filter((f) => !f.static);
          if (found) {
            meta.className = found.declaration.id;
            if (found.declaration.ext.length) warnings.add("Only declared fields included at " + path + ".");
          } else {
            const names = paths.filter((p) => p.startsWith(path + ".")).map((p) => p.slice(path.length + 1).split(/[.\[]/, 1)[0]);
            fields = [...new Set(names)].filter((n) => /^[a-zA-Z_$][\w$]*$/.test(n)).map((name) => ({ name }));
            if (fields.length) warnings.add("Inferred object shape at " + path + " from guards or hints. Check missing fields.");
          }
          if (!fields.length) unresolved.add(path);
          const ancestors = [...stack, found?.declaration.name || type];
          const children = fields.map((f) => build(path + "." + f.name, f.type, found?.context, ancestors, weight));
          meta.kind = "object";
          meta.fields = children.map((c) => c.meta);
          domain = D.product(children.map((c) => c.domain), (items) => Object.fromEntries(items.map((v, i) => [fields[i].name, v])));
        }
        if (nullable && meta.kind !== "cutoff") {
          meta.nullable = true;
          domain = D.union([domain, D.scalar([null])]);
        }
        return { domain, meta };
      }
      const inputs = params.map((p, i) => {
        const declaration = source?.signature[i]?.type;
        const input = build(p.name, declaration || p.type);
        if (!declaration && input.meta.from === "declaration") input.meta.from = "joern";
        Object.assign(input.meta, { name: p.name, joernType: p.type, index: p.index });
        return input;
      });
      for (const [options, used, name] of [[types, usedTypes, "types"], [values, usedValues, "values"]]) {
        for (const path of Object.keys(options)) if (!used.has(path)) throw Error("Unused " + name + " path: " + path + ". Check parameter names and use [] for elements.");
      }
      const result = {
        ...base,
        method: identify(m),
        parameters: inputs.map((i) => i.meta),
        seed,
        limit,
        maxSize,
        includeNulls,
        guards: guards.slice(0, 64).map(({ line, expression }) => ({ line, expression })),
        warnings: [...warnings],
        unresolved: [...unresolved],
        ready: !unresolved.size
      };
      if (unresolved.size) return { ...result, hint: 'Supply types for unresolved paths or their fields, e.g. {"order.qty":"int"}. Check source access and the retained revision.' };
      const sampled = D.sample(D.product(inputs.map((i) => i.domain), (items) => items), limit, seed, args.offset);
      return {
        ...result,
        ...sampled,
        hints: [
          "Each case is one argument array in parameter order. Convert set arrays to sets and objects to your DTOs before calling the method.",
          "Assert a property for each case. Save failing tuples, then simplify fields or shorten collections to isolate the failure.",
          sampled.exhaustive ? "All tuples in these finite domains were generated. Measure branch coverage separately." : sampled.strategy === "sample" ? 'Sample only. Change seed or pass offset "0" to enumerate all pages.' : sampled.nextOffset ? "Continue with nextOffset as offset and keep the same domains." : "Final page of the enumeration."
        ]
      };
    }
    module2.exports = { generate };
  }
});

// lib/column-lineage.js
var require_column_lineage = __commonJS({
  "lib/column-lineage.js"(exports2, module2) {
    var ID = require_semantic_identity();
    var norm = ID.norm;
    var RESERVED = new Set("select from join inner left right full outer cross on where group order having limit offset returning set values into update insert delete using as and or not null true false case when then else end begin return perform distinct all union intersect except exists for each row language create function procedure replace view materialized table with recursive over partition by asc desc conflict do only lateral".split(" "));
    var tableIndexes = /* @__PURE__ */ new WeakMap();
    function tokens(sql) {
      const out = [], re = /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|[A-Za-z_][\w$]*|:=|::|<=|>=|<>|!=|\S/g;
      let line = 1, last = 0;
      for (const m of String(sql || "").matchAll(re)) {
        line += sql.slice(last, m.index).split("\n").length - 1;
        last = m.index;
        const text = m[0];
        if (/^(--|\/\*)/.test(text)) continue;
        if (out.length >= 2e4) {
          out.truncated = true;
          break;
        }
        out.push({ text, word: /^"/.test(text) ? text.slice(1, -1).replace(/""/g, '"').toLowerCase() : text.toLowerCase(), literal: /^'/.test(text), quoted: /^"/.test(text), line, at: m.index });
      }
      return out;
    }
    function analyze(sql, catalog2, { schema, triggerTables = [] } = {}) {
      sql = String(sql || "");
      const clipped = sql.length > 256 * 1024;
      if (clipped) sql = sql.slice(0, 256 * 1024);
      const all = tokens(sql), hits = [], gaps = [], hitKeys = /* @__PURE__ */ new Set(), columnNames = /* @__PURE__ */ new Map();
      if (clipped || all.truncated) gaps.push({ kind: "sql-analysis-limit", line: 1, detail: "Column analysis is limited to 256 Ki characters and 20000 tokens; remaining SQL was not analyzed." });
      let tables = catalog2._revision ? tableIndexes.get(catalog2) : null;
      if (!tables) {
        tables = new Map((catalog2.tables || []).map((t) => [ID.qualified(t.schema, t.name), t]));
        tableIndexes.set(catalog2, tables);
      }
      const resolve = (name) => {
        name = norm(name);
        if (tables.has(name)) return [name];
        if (name.includes(".")) return [];
        const preferred = [schema, "public"].filter(Boolean).map((s) => `${s.toLowerCase()}.${name}`).find((k) => tables.has(k));
        return preferred ? [preferred] : [...tables.keys()].filter((k) => k.endsWith(`.${name}`));
      };
      let parts = [], cur = [];
      for (const t of all) {
        if (t.word === ";") {
          if (cur.length) parts.push(cur);
          cur = [];
        } else cur.push(t);
      }
      if (cur.length) parts.push(cur);
      const addGap = (kind, line, detail) => {
        if (!gaps.some((g) => g.kind === kind && g.line === line && g.detail === detail)) gaps.push({ kind, line, detail });
      };
      for (const ts of parts) {
        if (ts.some((t) => t.quoted && /[A-Z]|[^A-Za-z0-9_$]/.test(t.text.slice(1, -1)))) {
          addGap("quoted-identifier-lineage-unsupported", ts.find((t) => t.quoted).line, "Case-sensitive or special quoted identifiers retain canonical identity; column parsing requires a SQL parser adapter.");
          continue;
        }
        const refs = [], declarations = /* @__PURE__ */ new Set();
        let update = null, insert = null;
        for (let i = 0; i < ts.length; i++) {
          const w = ts[i].word;
          if (w === "execute") addGap("dynamic-sql", ts[i].line, "Runtime SQL requires observed queries or a reviewed resolver; string construction is not complete static lineage.");
          if (w === "merge") addGap("unsupported-sql-merge", ts[i].line, "MERGE column effects require a parser/runtime adapter.");
          if (!["from", "join", "update", "into", "using"].includes(w)) continue;
          let j = i + 1;
          if (ts[j]?.word === "only") j++;
          if (!ts[j] || ts[j].literal || !/^\w+$/.test(ts[j].word)) continue;
          let name = ts[j].word;
          declarations.add(j);
          if (ts[j + 1]?.word === "." && ts[j + 2]) {
            name += "." + ts[j + 2].word;
            declarations.add(j + 2);
            j += 2;
          }
          if (ts[j + 1]?.word === "(" && w !== "into") continue;
          const found = resolve(name);
          if (!found.length) {
            addGap("unresolved-relation", ts[i].line, name);
            continue;
          }
          if (found.length > 1) addGap("ambiguous-relation", ts[i].line, name);
          let a = j + 1;
          if (ts[a]?.word === "as") a++;
          const alias = ts[a] && !RESERVED.has(ts[a].word) && /^[\w$]+$/.test(ts[a].word) && !ts[a].literal ? ts[a].word : name.split(".").pop();
          if (alias !== name.split(".").pop()) declarations.add(a);
          for (const table of found) refs.push({ table, alias, word: w, index: i, name });
          if (w === "update") update = found;
          if (w === "into") insert = { tables: found, at: j + 1 };
        }
        for (const table of triggerTables) for (const alias of ["old", "new"]) refs.push({ table: norm(table), alias, word: "trigger", index: -1 });
        const hasCol = (table, col) => {
          if (!columnNames.has(table)) columnNames.set(table, new Set((tables.get(table)?.columns || []).map((c) => norm(c.name))));
          return columnNames.get(table).has(col);
        };
        const emit = (table, column, access, t, extra = {}) => {
          const k = `${table}|${column}|${access}|${t.line}|${t.at}`;
          if (!hitKeys.has(k)) {
            hitKeys.add(k);
            hits.push({ key: k, table, column, access, line: t.line, offset: t.at, ...extra });
          }
        };
        const insertCols = /* @__PURE__ */ new Set(), setTargets = /* @__PURE__ */ new Set();
        const setStart = ts.findIndex((t) => t.word === "set");
        if (setStart >= 0) {
          let start = setStart + 1, paren = 0, cases = 0, assigned = false;
          for (let j = start; j < ts.length; j++) {
            const w = ts[j].word;
            if (paren === 0 && cases === 0 && ["where", "returning", "from"].includes(w)) break;
            if (w === "(") paren++;
            if (w === ")") paren--;
            if (w === "case") cases++;
            if (w === "end" && cases) cases--;
            if (w === "=" && paren === 0 && cases === 0 && !assigned) {
              assigned = true;
              const left = ts.slice(start, j);
              if (left.length === 1 || left.length === 3 && left[1].word === ".") setTargets.add(j - 1);
              else addGap("complex-set-target", ts[j].line, "Tuple/generated SET target requires a parser adapter.");
            }
            if (w === "," && paren === 0 && cases === 0) {
              start = j + 1;
              assigned = false;
            }
          }
        }
        if (insert && ts[insert.at]?.word !== "(") {
          for (const table of insert.tables) for (const col of tables.get(table)?.columns || []) emit(table, norm(col.name), "write", ts[insert.at] || ts[0], { syntax: "implicit-insert-target" });
          addGap("implicit-insert-columns", ts[0].line, "All relation columns are candidates; generated/default column effects require runtime verification.");
        }
        if (ts.some((t) => t.word === "delete")) for (const r of refs.filter((r2) => r2.word === "from").slice(0, 1)) for (const col of tables.get(r.table)?.columns || []) emit(r.table, norm(col.name), "write", ts[0], { syntax: "delete-row" });
        if (insert && ts[insert.at]?.word === "(") {
          let i = insert.at + 1;
          for (; i < ts.length && ts[i].word !== ")"; i++) if (/^[\w$]+$/.test(ts[i].word)) {
            insertCols.add(i);
            for (const table of insert.tables) if (hasCol(table, ts[i].word)) emit(table, ts[i].word, "write", ts[i], { syntax: "insert-target" });
          }
        }
        for (let i = 0; i < ts.length; i++) {
          const t = ts[i], w = t.word;
          if (w === "*" && ts[i - 1]?.word !== "(" && (ts[i - 1]?.word === "." && ts[i - 2] && ["select", "returning", ","].includes(ts[i - 3]?.word) || ["select", "returning", ",", "distinct", "all"].includes(ts[i - 1]?.word)) && ["from", "into", ",", ";"].includes(ts[i + 1]?.word || ";")) {
            const qual2 = ts[i - 1]?.word === "." ? ts[i - 2]?.word : null;
            const before2 = ts.slice(0, i).map((x) => x.word);
            if (!before2.includes("select") && !before2.includes("returning")) continue;
            const rr2 = qual2 ? refs.filter((r) => r.alias === qual2 || r.table === qual2) : refs.filter((r) => r.word !== "trigger");
            for (const r of rr2) for (const col of tables.get(r.table)?.columns || []) emit(r.table, norm(col.name), "read", t, { syntax: "star-expansion" });
            continue;
          }
          if (t.literal || ts[i - 1]?.word === ":" || declarations.has(i) || insertCols.has(i) || RESERVED.has(w) || !t.quoted && !/^[A-Za-z_][\w$]*$/.test(t.text)) continue;
          if (ts[i + 1]?.word === "." || ts[i + 1]?.word === "(" || ts[i - 1]?.word === "as" || ts[i - 1]?.word === "::") continue;
          const qual = ts[i - 1]?.word === "." ? ts[i - 2]?.word : null;
          let rr = refs.filter((r) => hasCol(r.table, w) && (qual ? r.alias === qual || r.table === qual : r.word !== "trigger"));
          rr = [...new Map(rr.map((r) => [r.table + "|" + (qual || ""), r])).values()];
          if (!rr.length) continue;
          const assignment = ["=", ":="].includes(ts[i + 1]?.word), setAt = ts.findIndex((x) => x.word === "set");
          const before = ts.slice(0, i).map((x) => x.word), lastClause = [...before].reverse().find((x) => ["where", "on", "having", "select", "returning", "set", "values", "join", "from"].includes(x));
          let access = lastClause === "where" || lastClause === "on" || lastClause === "having" ? "predicate" : "read";
          if (qual === "new" && assignment) access = "write";
          else if (assignment && setTargets.has(i)) {
            rr = rr.filter((r) => update?.includes(r.table));
            access = "write";
          }
          if (!qual && rr.length > 1) {
            addGap("ambiguous-column", t.line, w);
            access = "unknown";
          }
          for (const r of rr) emit(r.table, w, access, t, { syntax: qual === "old" || qual === "new" ? `trigger-${qual}` : access === "write" ? "set-target" : lastClause || "expression", ambiguous: !qual && rr.length > 1 || void 0 });
        }
        if (ts.some((t) => t.word === "with")) addGap("cte-or-nested-scope", ts.find((t) => t.word === "with").line, "Nested alias scopes require a SQL parser adapter; results are candidates.");
        if (ts.filter((t) => t.word === "select").length > 1) addGap("nested-query-scope", ts.find((t) => t.word === "select").line, "Nested query scopes may shadow aliases.");
      }
      return { protocol: "dt.column-lineage/v1", hits: hits.map(({ key, ...h }) => h), gaps, coverage: { parser: "bounded-sql-lexer/v1", exhaustive: false, supported: ["select", "star", "update-set", "insert-columns", "where", "join-on", "returning", "trigger-old-new"], unsupported: ["dynamic-sql", "nested-alias-scopes", "merge", "runtime-generated-queries"] } };
    }
    function catalog(catalog2, env, emit = {}) {
      const edges = [], gaps = [];
      const edge = (e) => emit.edge ? emit.edge(e) : edges.push(e);
      const gap = (g) => emit.gap ? emit.gap(g) : gaps.push(g);
      for (const f of catalog2.functions || []) {
        const user = ID.qualified(f.schema, f.name);
        if (!/^(sql|plpgsql)$/.test(f.lang || "")) {
          gap({ kind: "unsupported-function-language", db: catalog2.db, user, language: f.lang });
          continue;
        }
        const r = analyze(f.body, catalog2, { schema: f.schema, triggerTables: (catalog2.triggers || []).filter((t) => norm(t.function) === user).map((t) => t.table) });
        for (const h of r.hits) edge({ env, db: catalog2.db, revision: catalog2.syncedAt || null, target: `${h.table}.${h.column}`, targetKind: "column", user, userKind: f.kind || "function", role: h.access, access: h.access, where: `${user}:${h.line}`, line: h.line, source: "db", detail: h.syntax, syntax: h.syntax, ...h.ambiguous ? { ambiguous: true } : {} });
        for (const g of r.gaps) gap({ ...g, db: catalog2.db, user, source: "db" });
      }
      for (const v of catalog2.tables || []) if (v.definition) {
        const user = ID.qualified(v.schema, v.name), r = analyze(v.definition, catalog2, { schema: v.schema });
        for (const h of r.hits) edge({ env, db: catalog2.db, revision: catalog2.syncedAt || null, target: `${h.table}.${h.column}`, targetKind: "column", user, userKind: v.kind, role: h.access, access: h.access, where: `${user}:${h.line}`, line: h.line, source: "db", detail: h.syntax });
        for (const g of r.gaps) gap({ ...g, db: catalog2.db, user, source: "db" });
      }
      return { edges, gaps };
    }
    module2.exports = { tokens, analyze, catalog };
  }
});

// lib/semantic-effects.js
var require_semantic_effects = __commonJS({
  "lib/semantic-effects.js"(exports2, module2) {
    var { tokens } = require_column_lineage();
    var identifier = (t) => t && (t.quoted || /^[a-z_][\w$]*$/i.test(t.text));
    var name = (t) => t.quoted ? t.text.slice(1, -1).replaceAll('""', '"') : t.word;
    function statement(site) {
      const sql = site.sql;
      if (!sql || sql.length > 12e3 || sql.endsWith("\u2026")) return;
      const ts = tokens(sql);
      if (site.queryKind) for (let n = 0; n < ts.length; n++) {
        const t = ts[n], next = ts[n + 1];
        if (!next || next.at !== t.at + 1) continue;
        let index;
        if (t.text === ":" && identifier(next)) {
          const names = site.paramNames || [];
          if (names.includes(next.text) && names.indexOf(next.text) === names.lastIndexOf(next.text)) index = names.indexOf(next.text) + 1;
        } else if (t.text === "?" && /^\d$/.test(next.text)) {
          const digits = /^\d+/.exec(sql.slice(next.at))[0];
          index = Number(digits);
          ts.splice(n + 1, digits.length);
          t.text += digits;
        } else continue;
        if (t.text === ":") {
          t.text += next.text;
          ts.splice(n + 1, 1);
        }
        if (index) t.argument = site.inputs?.["Argument " + index];
      }
      if (ts.at(-1)?.text === ";") ts.pop();
      if (!ts.length || ts.some((t) => t.text === ";" || t.text === "$" || t.text === "[")) return;
      const op = ts[0].word;
      let i = op === "update" ? 1 : op === "insert" && ts[1]?.word === "into" ? 2 : op === "delete" && ts[1]?.word === "from" ? 2 : op === "select" ? ts.findIndex((t) => t.word === "from") + 1 : 0;
      if (!i || !identifier(ts[i])) return;
      let table = name(ts[i++]);
      if (ts[i]?.text === "." && identifier(ts[i + 1])) {
        table += "." + name(ts[i + 1]);
        i += 2;
      }
      if (ts[i]?.text === "(" && op !== "insert") return;
      const args = site.inputs || {}, out = { op, table, fields: /* @__PURE__ */ new Map(), bindings: /* @__PURE__ */ new Map(), mentions: /* @__PURE__ */ new Set(), functions: /* @__PURE__ */ new Set() };
      let depth = 0, parameter = 0;
      for (let n = 0; n < ts.length; n++) {
        const t = ts[n];
        if (t.text === ")") depth--;
        if (depth < 0) return;
        t.depth = depth;
        if (t.text === "(") depth++;
        if (identifier(t)) {
          out.mentions.add(name(t));
          if (ts[n + 1]?.text === "(" && n !== i - 1 && !["values", "in", "where", "and", "or", "not", "as", "select", "returning", "set", "on", "case", "when", "then", "else", "exists"].includes(t.word))
            out.functions.add((ts[n - 1]?.text === "." && identifier(ts[n - 2]) ? name(ts[n - 2]) + "." : "") + name(t));
        }
        if (t.text === "?") t.bind = ++parameter;
      }
      if (depth) return;
      const positional = parameter === Object.keys(args).filter((k) => /^Parameter \d+$/.test(k)).length;
      const bound = (t) => t.argument ?? (t.bind && positional ? args["Parameter " + t.bind] : void 0);
      function text(list) {
        if (!list.length) return;
        let s = "", at = list[0].at;
        for (const t of list) {
          s += sql.slice(at, t.at) + (bound(t) ?? t.text);
          at = t.at + t.text.length;
        }
        return s;
      }
      function write(field, list) {
        out.fields.set(field, text(list));
        out.bindings.set(field, list.map(bound).filter(Boolean));
      }
      const split = (a, b, d) => {
        const parts = [];
        for (let n = a; n <= b; n++) if (n === b || ts[n].depth === d && ts[n].text === ",") {
          parts.push(ts.slice(a, n));
          a = n + 1;
        }
        return parts;
      };
      const top = (word, start = i) => ts.findIndex((t, n) => n >= start && !t.depth && !t.quoted && t.word === word);
      const where = top("where"), end = top("returning");
      if (where >= 0) out.condition = text(ts.slice(where + 1, end < 0 ? void 0 : end));
      if (op === "update") {
        const set = top("set");
        if (set < 0 || top("from") >= 0) return out;
        for (const part of split(set + 1, where >= 0 ? where : end >= 0 ? end : ts.length, 0)) {
          const eq = part.findIndex((t) => !t.depth && t.text === "=");
          if ((eq === 1 || eq === 3 && part[1].text === ".") && identifier(part[eq - 1]) && part.length > eq + 1)
            write(name(part[eq - 1]), part.slice(eq + 1));
        }
      } else if (op === "insert" && ts[i]?.text === "(") {
        const close = top(")"), values = top("values");
        if (close < i || values !== close + 1 || ts[values + 1]?.text !== "(") return out;
        const last = top(")", values + 2);
        if (last < 0 || last + 1 < ts.length && last + 1 !== end) return out;
        const cols = split(i + 1, close, 1), vals = split(values + 2, last, 1);
        if (cols.length === vals.length && cols.every((c) => c.length === 1 && identifier(c[0])))
          cols.forEach(([col], n) => write(name(col), vals[n]));
      }
      return out;
    }
    var kinds = { "db-write": "Postgres", "db-read": "Postgres", "kafka-produce": "Kafka", "http-egress": "REST" };
    function destination(v, stmt) {
      if (!v || !kinds[v.type]) return;
      const b = v.boundary || {}, kind = kinds[v.type];
      const target = kind === "Postgres" ? (v.queryKind ? [b.schema, b.table].filter(Boolean).join(".") : stmt?.table) || b.table && [b.schema, b.table].filter(Boolean).join(".") : kind === "Kafka" ? b.topic || b.topicExpression || v.inputs?.Topic : b.path || b.pathExpression ? [b.method, (b.host || "") + (b.path || b.pathExpression)].filter(Boolean).join(" ") : v.inputs?.URL;
      return { kind, target: target || "Unresolved \xB7 " + v.file + ":" + v.line };
    }
    var keys = (a, b) => /* @__PURE__ */ new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
    function outputs(site, parsed) {
      const result = /* @__PURE__ */ new Map();
      if (!site) return result;
      const inputs = site.inputs || {};
      function add(field, expression, variables = [expression]) {
        if (expression == null) return;
        const steps = [], args = [...new Set(variables)];
        if (args.length > 1) {
          steps.push({ kind: "Arguments", value: args.map((v) => {
            const item = Object.hasOwn(site.sources || {}, v) && site.sources[v];
            return item?.expression ? v + " = " + item.expression : v;
          }).join(", ") });
        } else for (const variable of args) {
          const origin = Object.hasOwn(site.sources || {}, variable) && site.sources[variable];
          if (origin?.expression && origin.expression !== variable)
            steps.push({ value: origin.expression, variable, kind: origin.caller ? "Caller" : "Assignment" });
          if (variable !== expression) steps.push({ value: variable, kind: "Argument" });
        }
        steps.push({ value: expression, kind: "Output" });
        result.set(field, steps);
      }
      if (site.type === "db-write" && parsed && ["insert", "update"].includes(parsed.op)) {
        for (const [field, expr] of parsed.fields) add(field, expr, parsed.bindings.get(field));
      }
      if (!site.incompleteWrites) for (const w of site.writes || []) {
        const key = w.columnName || w.field;
        if (site.writes.filter((v) => (v.columnName || v.field) === key).length !== 1) continue;
        const steps = [];
        if (w.source?.expression) steps.push({ value: w.source.expression, kind: "Assignment", write: w.field });
        steps.push({ value: w.value, kind: "Setter", write: w.field });
        result.set(key, steps);
      }
      if (site.type === "kafka-produce" || site.type === "http-egress") {
        for (const [key, expr] of Object.entries(inputs)) {
          if (site.type === "kafka-produce" ? ["Key", "Value", "Record / message", "Partition", "Timestamp"].includes(key) : ["Body", "Entity", "Request / URL", "URL"].includes(key))
            add(key, expr);
        }
      }
      return result;
    }
    function finalFlows(g, index, a, b, left, right) {
      const old = outputs(a, left), now = outputs(b, right);
      const start = g.flows.length;
      for (const field of /* @__PURE__ */ new Set([...old.keys(), ...now.keys()])) {
        const before = old.get(field), after = now.get(field);
        if (JSON.stringify(before) !== JSON.stringify(after)) g.flows.push({ field, index, before, after });
      }
      const site = a || b;
      if (g.flows.length === start && (!a || !b) && site.type !== "db-read" && (left || right)?.op !== "select") {
        const value = site.sql || site.code || site.type;
        const step = [{ value, kind: "Site" }];
        g.flows.push({ field: site.type === "db-write" ? "Write" : site.type === "kafka-produce" ? "Message" : "Request", index, before: a ? step : void 0, after: b ? step : void 0 });
      }
    }
    function summarize(data) {
      const groups = /* @__PURE__ */ new Map(), evidence = [...data.rows, ...data.impacted || []];
      const group = ({ kind, target }) => {
        const id = kind + " " + target;
        if (!groups.has(id)) groups.set(id, { kind, target, lines: [], refs: [], events: [], queries: [], flows: [] });
        return groups.get(id);
      };
      for (const [index, e] of (data.observations?.events || []).entries()) {
        const [prefix, ...rest] = e.key.split(" "), kind = { table: "Postgres", kafka: "Kafka", http: "REST" }[prefix];
        if (!kind) continue;
        const g = group({ kind, target: rest.join(" ") });
        g.events.push(index);
        const context = e.id + " \xB7 event " + e.index;
        const put = (field, a, b, column, final = true) => {
          g.lines.push({ field, a, b, column, context, level: "Observed" });
          if (final) g.flows.push({ field, event: index, before: a, after: b, context });
        };
        const prior = g.lines.length;
        if (e.beforeCount !== e.afterCount) put(kind === "Kafka" ? "Messages" : kind === "REST" ? "Requests" : "Row changes", String(e.beforeCount), String(e.afterCount));
        for (const k of keys(e.before, e.after)) {
          if (e.before[k] === e.after[k]) continue;
          const path = k.slice(1).split("/").map((x) => x.replaceAll("~1", "/").replaceAll("~0", "~"));
          let column;
          if (kind === "Postgres" && path[0] === "after" && path.length > 1) {
            path.shift();
            column = path[0];
          }
          put(path.join("."), e.before[k], e.after[k], column, kind !== "Postgres" || !k.startsWith("/before/") && k !== "/before");
        }
        if (prior === g.lines.length) put("Event", "Captured", "Changed outside visible fields", void 0, false);
      }
      for (const [index, r] of evidence.entries()) {
        if (r.category !== "port") continue;
        const sides = [r.before, r.after], sql = sides.map((v) => v?.sql && statement(v)), dest = sides.map((v, i) => destination(v, sql[i]));
        for (const key of new Set(dest.filter(Boolean).map((x) => JSON.stringify(x)))) {
          let add2 = function(field, x, y, column) {
            if ((x ?? void 0) !== (y ?? void 0)) g.lines.push({ field, a: x, b: y, level, context, index, column });
          };
          var add = add2;
          const g = group(JSON.parse(key)), [a, b] = sides.map((v, i) => JSON.stringify(dest[i]) === key ? v : null);
          const left = a && sql[0], right = b && sql[1];
          const level = r.change === "potential" ? "Possible" : !a ? "Added" : !b ? "Removed" : "Source";
          const context = (r.handler || "").split(":")[0].split(".").slice(-2).join(".");
          const prior = g.lines.length;
          g.refs.push(index);
          finalFlows(g, index, a, b, left, right);
          if (g.kind === "Postgres") {
            for (const column of new Set([...a?.writes || [], ...b?.writes || []].map((w) => w.columnName || w.field))) {
              const values = (v) => v?.writes?.filter((w) => (w.columnName || w.field) === column).map((w) => w.source?.expression || w.value).join(" | ") || void 0;
              const n = g.lines.length;
              add2(column + " \xB7 entity", values(a), values(b), column);
              if (g.lines.length !== n) g.lines.at(-1).level = "Possible";
            }
            add2("Statement", left?.op?.toUpperCase(), right?.op?.toUpperCase());
            for (const field of /* @__PURE__ */ new Set([...left?.fields?.keys() || [], ...right?.fields?.keys() || []])) {
              const x = left?.fields.get(field), y = right?.fields.get(field);
              add2(field, x, y, field);
              const first = a?.sources?.[x], last = b?.sources?.[y];
              add2(field + (first?.caller || last?.caller ? " \xB7 caller input" : " \xB7 assignment"), first?.expression, last?.expression, field);
            }
            add2("WHERE", left?.condition, right?.condition);
            if (g.lines.length === prior) add2("SQL", a?.sql, b?.sql);
          }
          if (g.kind !== "Postgres" || g.lines.length === prior) {
            for (const k of keys(a?.inputs, b?.inputs)) {
              if (k === "Statement" && a?.sql && b?.sql) continue;
              const x = a?.inputs?.[k], y = b?.inputs?.[k];
              add2(k, x, y);
              if (g.kind !== "Postgres") add2(k + " \xB7 source", a?.sources?.[x]?.expression, b?.sources?.[y]?.expression);
            }
          }
          const guards = (v) => (v?.frames || []).flatMap((f) => f.site?.guard ? [f.site.guard] : []).join(" \xB7 ") || void 0;
          if (a && b) {
            const owner = (v) => v.frames?.find((f) => f.site?.guard)?.name?.split(":")[0].split(".").slice(-2).join(".");
            const n = g.lines.length;
            add2("Caller condition", guards(a), guards(b));
            if (g.lines.length !== n) {
              const line = g.lines.at(-1);
              line.context = owner(b) || owner(a) || context;
              line.level = "Possible";
              if (prior === n && right?.fields?.size === 1) {
                line.column = [...right.fields.keys()][0];
                line.field = line.column + " \xB7 caller condition";
              }
            }
          }
          if (prior === g.lines.length) add2("Call", a?.code, b?.code);
          if (prior === g.lines.length) add2("Order", a?.sourceOrder, b?.sourceOrder);
          if (prior === g.lines.length) {
            const code = (v) => v?.frames?.find((f) => f.site?.code)?.site.code;
            add2("Upstream code", code(a), code(b));
          }
          if (prior === g.lines.length) g.lines.push({ field: g.kind === "Postgres" ? (a || b).type === "db-read" ? "Read" : "Write" : "Call", a: a && (a.queryKind || context), b: b && (b.queryKind || context), level, context, index });
        }
      }
      const order = ["Postgres", "Kafka", "REST"];
      const result = [...groups.values()];
      for (const g of result) {
        g.columns = [...new Set(g.lines.map((l) => l.column).filter(Boolean))];
        g.lines.sort((x, y) => Number(y.level === "Observed") - Number(x.level === "Observed") || Number(x.field === "Caller condition") - Number(y.field === "Caller condition"));
        const seen = /* @__PURE__ */ new Set();
        g.lines = g.lines.filter((line) => {
          if (!/caller condition$/i.test(line.field)) return true;
          const key = JSON.stringify([line.field, line.a, line.b, line.context]);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        g.related = [];
        const references = (side) => {
          const functions = /* @__PURE__ */ new Set(), handlers = /* @__PURE__ */ new Set();
          for (const index of g.refs) {
            const v = evidence[index][side];
            if (!v) continue;
            const parsed = v.sql && statement(v);
            if (destination(v, parsed)?.target !== g.target) continue;
            if (parsed) g.queries.push({ index, side, op: parsed.op, columns: g.columns.filter((c) => parsed.mentions.has(c)), writes: [...parsed.fields.keys()], functions: [...parsed.functions] });
            for (const fn of parsed?.functions || []) functions.add(fn);
            for (const frame of v.frames || []) if (frame.name) handlers.add(frame.name.split(":")[0].split(".").slice(-2).join("."));
          }
          return { functions: [...functions].sort(), handlers: [...handlers] };
        };
        g.before = references("before");
        g.after = references("after");
        if (g.kind !== "Postgres") continue;
        for (const [i, v] of (data.sqlContext || []).entries()) {
          if (v.target !== g.target || !g.columns.some((c) => v.columns.includes(c))) continue;
          const parsed = statement(v);
          g.related.push(i);
          if (parsed) for (const side of ["before", "after"]) {
            if (g.refs.some((j) => evidence[j][side]?.sql === v.sql && evidence[j][side]?.file === v[side]?.file && evidence[j][side]?.line === v[side]?.line)) continue;
            g.queries.push({ related: i, side, op: parsed.op, columns: g.columns.filter((c) => v.columns.includes(c)), writes: [...parsed.fields.keys()], functions: [...parsed.functions] });
          }
        }
      }
      return result.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || Number(!!b.events.length) - Number(!!a.events.length) || a.target.localeCompare(b.target));
    }
    function branches(data) {
      if (data.snapshots.length !== 2) return [];
      return ["before", "after"].map((side, i) => {
        const saved = data.versions?.[i];
        const rows = saved?.rows || [...data.rows, ...data.impacted || []].filter((r) => r.category === "port" && r[side]).map((r) => ({ category: "port", handler: r.handler, change: "detected", after: r[side] }));
        return { groups: summarize({ rows }), ...!saved ? { rows, partial: true } : {} };
      });
    }
    module2.exports = { summarize, statement, destination, branches };
  }
});

// lib/semantic-snapshot.js
var require_semantic_snapshot = __commonJS({
  "lib/semantic-snapshot.js"(exports2, module2) {
    var clip = (v) => typeof v === "string" && v.length > 2200 ? v.slice(0, 2200) + "\u2026" : v;
    function effect(r, c) {
      const detail = { type: r.portType, boundary: r.boundary, code: c?.code || r.code };
      const args = (c?.arguments || []).filter((a) => a.index > 0).sort((a, b) => a.index - b.index).map((a) => a.code);
      let names = [];
      if (r.repository) {
        detail.queryKind = r.repository.origin;
        detail.sql = r.repository.sql;
        if (detail.sql && r.repository.params?.length === args.length) detail.paramNames = r.repository.params;
      } else if (r.portType.startsWith("db-") && args.length) {
        names = ["Statement"];
        if (c?.name === "update") for (let i = 1; i < args.length; i++) names.push("Parameter " + i);
        if (/^"[^"]*"$/.test(args[0])) {
          try {
            detail.sql = JSON.parse(args[0]);
          } catch {
          }
          if (detail.sql) {
            const tables = require_extract().sqlRefs(detail.sql).map((t) => t.table);
            if (tables.length && !r.boundary) detail.boundary = { table: tables.join(", ") };
          }
        }
      } else if (r.portType === "kafka-produce" && ["send", "sendDefault"].includes(c?.name)) {
        const topic = c.name === "send" ? ["Topic"] : [];
        const fields = [[], ["Value"], ["Key", "Value"], ["Partition", "Key", "Value"], ["Partition", "Timestamp", "Key", "Value"]];
        names = args.length === 1 && topic.length ? ["Record / message"] : [...topic, ...fields[args.length - topic.length] || []];
      } else if (r.portType === "http-egress" && /RestTemplate\./.test(c?.methodFullName)) {
        names = c.name === "exchange" ? ["Request / URL", "Method", "Entity"] : /^(post|put)/.test(c.name) ? ["URL", "Body"] : ["URL"];
      }
      if (args.length) detail.inputs = Object.fromEntries(args.map((a, i) => [names[i] || "Argument " + (i + 1), clip(a)]));
      return detail;
    }
    function locate(a, r, origin) {
      const s = origin(a, r.file);
      return { repo: s.repo, sha: s.sha, file: s.file, line: r.line, column: r.column, workspace: s.repo === a.repo ? a.workspace : void 0, revisionKey: s.revisionKey };
    }
    function entityReader(a, db, origin) {
      const read = db.prepare("select raw from records where type in ('call','fact') and method=? and line<=? order by line, json_extract(raw,'$.column') limit 1001");
      return (port, call, detail, location) => {
        if (!call || !/^save(?:AndFlush)?$/.test(port.repository?.method) || detail.sql) return;
        const receiver = detail.inputs?.["Argument 1"];
        if (!/^(?:this\.)?[\w$]+$/.test(receiver || "")) return;
        const records2 = read.all(String(port.method), call.line);
        if (records2.length > 1e3) {
          location.incompleteWrites = true;
          return;
        }
        const writes = [], values = /* @__PURE__ */ new Map(), mapping = port.repository.mapping;
        let uncertain = false;
        for (const { raw } of records2) {
          const r = JSON.parse(raw);
          if (r.line === call.line && !(r.column && call.column && r.column < call.column)) continue;
          let field, value;
          if (r.type === "fact" && r.kind === "transformation") {
            const m = /^(?:[\w$.<>]+\s+)*([\w$.]+)\s*=(?!=)\s*(.+?);?$/s.exec(r.expression);
            if (!m) continue;
            if (m[1] === receiver) {
              writes.length = 0;
              uncertain = false;
              continue;
            }
            if (!m[1].startsWith(receiver + ".")) {
              values.set(m[1], values.has(m[1]) ? null : { ...locate(a, r, origin), expression: clip(m[2]) });
              continue;
            }
            field = m[1].slice(receiver.length + 1);
            value = m[2];
            if (!/^[\w$]+$/.test(field)) continue;
          } else if (r.type === "call" && /^set[A-Z]/.test(r.name)) {
            const owner = r.arguments?.find((x) => x.index === 0)?.code || r.code?.split("(")[0].split(".").slice(0, -1).join(".");
            const args = r.arguments?.filter((x) => x.index > 0);
            if (owner !== receiver || args?.length !== 1) continue;
            field = r.name.slice(3).replace(/^[A-Z](?![A-Z])/, (v) => v.toLowerCase());
            value = args[0].code;
          } else continue;
          const meta = mapping?.fields?.find((x) => x.name === field);
          if (meta?.transient) continue;
          if (writes.length >= 80) {
            uncertain = true;
            break;
          }
          writes.push({
            ...locate(a, r, origin),
            receiver,
            field,
            columnName: meta?.column,
            value: clip(value),
            source: values.get(value) || void 0,
            code: r.code || r.expression,
            declaration: meta && locate(a, { file: mapping.file, line: meta.line }, origin)
          });
        }
        if (uncertain) location.incompleteWrites = true;
        if (writes.length) {
          location.writes = writes;
          detail.entityValues = writes.map(({ field, columnName, value, source }) => [field, columnName, value, source?.expression]);
        }
      };
    }
    function* records(a, db, origin, counts, onlyPorts, bindings) {
      db.function("source_key", { deterministic: true }, (file) => {
        const s = origin(a, file);
        return JSON.stringify([s.repo, s.file]);
      });
      const sql = `SELECT r.raw, source_key(r.file) AS src, CASE WHEN r.type='symbol' THEN r.full_name ELSE coalesce(m.full_name,'') END AS handler,
    CASE r.type WHEN 'port' THEN 0 WHEN 'symbol' THEN 1 WHEN 'guard' THEN 2 WHEN 'fact' THEN 3 ELSE 4 END AS rank
    FROM records r LEFT JOIN records m ON m.type='symbol' AND m.id=r.method
    WHERE r.type IN (${onlyPorts ? "'port'" : "'port','symbol','guard','fact','call'"})
    ORDER BY rank,src,handler,r.name,r.line,json_extract(r.raw,'$.column'),r.id`;
      const call = db.prepare("select raw from records where type='call' and id=?");
      const writes = entityReader(a, db, origin);
      let previous, occurrence = 0;
      for (const { raw, src, handler, rank } of db.prepare(sql).iterate()) {
        const r = JSON.parse(raw);
        const group = JSON.stringify([rank, src, handler, r.name || ""]);
        occurrence = group === previous ? occurrence + 1 : 0;
        previous = group;
        const c = r.type === "port" && r.call ? JSON.parse(call.get(String(r.call))?.raw || "null") : null;
        const location = locate(a, c || r, origin);
        if (r.repository?.file) location.declaration = locate(a, r.repository, origin);
        const detail = r.type === "symbol" ? { signature: r.fullName, bodyDigest: r.bodyDigest, returns: r.returnType } : r.type === "port" ? effect(r, c) : r.type === "fact" ? { code: r.expression, kind: r.kind } : r.type === "guard" ? { guard: r.expression, kind: r.kind } : { signature: r.methodFullName, code: r.code, dispatch: r.dispatch };
        if (r.type === "port" && r.repository) {
          if (r.repository.source) location.sqlSource = locate(a, r.repository.source, origin);
          writes(r, c, detail, location);
        }
        if (r.type === "port" && detail.inputs?.Statement && !detail.sql) {
          const site = { ...location, inputs: { Statement: detail.inputs.Statement } };
          bindings({ method: String(r.method) }, site);
          const source = site.sources?.[detail.inputs.Statement];
          if (source && /^"[^"]*"$/.test(source.expression)) {
            try {
              const literal = JSON.parse(source.expression);
              if (typeof literal === "string") {
                detail.sql = literal;
                location.declaration = source;
              }
            } catch {
            }
          }
        }
        counts[r.type] = (counts[r.type] || 0) + 1;
        yield { key: [rank, src, handler || "", r.name || "", occurrence], method: String(r.caller || r.method || r.id), category: r.type, detail, location, handler };
      }
    }
    function order(a, b) {
      if (!a) return 1;
      if (!b) return -1;
      for (let i = 0; i < a.key.length; i++) {
        const x = a.key[i], y = b.key[i];
        if (x === y) continue;
        return typeof x === "number" ? x - y : Buffer.compare(Buffer.from(x), Buffer.from(y));
      }
      return 0;
    }
    function pairPorts(left, right) {
      const matches = /* @__PURE__ */ new Map(), used = /* @__PURE__ */ new Set();
      for (const key of [(d) => JSON.stringify(d), (d) => JSON.stringify([d.type, d.boundary]), (d) => d.type]) {
        const buckets = /* @__PURE__ */ new Map();
        for (const r of right) if (!used.has(r)) {
          const k = key(r.detail);
          if (!buckets.has(k)) buckets.set(k, []);
          buckets.get(k).push(r);
        }
        for (const bucket of buckets.values()) bucket.reverse();
        for (const l of left) if (!matches.has(l)) {
          const r = buckets.get(key(l.detail))?.pop();
          if (r) {
            matches.set(l, r);
            used.add(r);
          }
        }
      }
      const positions = new Map(right.filter((r) => used.has(r)).map((r, i) => [r, i + 1]));
      let index = 0;
      const pairs = left.map((l) => {
        const r = matches.get(l);
        if (r && positions.get(r) !== ++index) {
          l.detail.sourceOrder = index;
          r.detail.sourceOrder = positions.get(r);
        }
        return [l, r];
      });
      return [...pairs, ...right.filter((r) => !used.has(r)).map((r) => [null, r])];
    }
    function tracer(a, db, origin, changes, limits, single = false) {
      const excerpts = single && db.prepare("select raw from records where method=? and type in ('guard','fact') order by line, id limit 6");
      const callers = db.prepare(`select c.raw from targets t join records c on c.type='call' and c.id=t.call_id where t.target_id=? limit 17`);
      const method = db.prepare("select raw from records where type='symbol' and id=?");
      const entry = db.prepare("select raw from records where type='port' and method=? and json_extract(raw,'$.portType') in ('http-ingress','kafka-consume') limit 1");
      const cache = /* @__PURE__ */ new Map();
      let budget = 12e3;
      return (id) => {
        if (cache.has(id)) return cache.get(id);
        const queue = [[id, []]], seen = /* @__PURE__ */ new Set();
        let best = [], score = -1;
        while (queue.length && seen.size < 96 && budget > 0) {
          const [key, path, via, callback] = queue.shift();
          if (seen.has(key)) continue;
          seen.add(key);
          budget--;
          const m = method.get(key);
          if (!m) continue;
          const r = JSON.parse(m.raw), start = entry.get(key);
          const frame = {
            ...locate(a, via || r, origin),
            name: clip(r.fullName),
            callback,
            site: changes.get(key),
            declarationLine: r.line,
            call: via?.code?.slice(0, 480),
            params: r.parameters?.filter((p) => p.index > 0).slice(0, 12).map((p) => p.name).join(", ").slice(0, 200),
            entry: start && JSON.parse(start.raw).boundary
          };
          if (single) frame.excerpts = excerpts.all(key).map(({ raw }) => {
            const item = JSON.parse(raw);
            return { line: item.line, kind: item.kind, category: item.type, code: item.expression?.slice(0, 320) };
          });
          const next = [frame, ...path];
          const rank = (next.some((f) => f.site) ? 100 : 0) + (start ? 50 : 0) + next.length;
          if (rank > score) {
            best = next;
            score = rank;
          }
          if (start) continue;
          const parents = callers.all(key);
          if (parents.length > 16 || next.length >= 24 && parents.length) limits.partial = true;
          if (next.length < 24) for (const p of parents.slice(0, 16)) {
            const c = JSON.parse(p.raw);
            queue.push([String(c.caller), next, c, c.callbackTargets?.map(String).includes(key) || void 0]);
          }
        }
        if (queue.length) limits.partial = true;
        cache.set(id, best);
        return best;
      };
    }
    function assignments(a, db, origin, limits) {
      const symbol = db.prepare("select raw from records where type='symbol' and id=?");
      const caller = db.prepare("select c.raw from targets t join records c on c.type='call' and c.id=t.call_id where t.target_id=? limit 2");
      const read = db.prepare("select raw from records where type='fact' and method=? and line<=? limit 401");
      return (record, site) => {
        if (!site?.inputs) return;
        const variables = new Set(Object.values(site.inputs).filter((v) => /^[a-zA-Z_$][\w$]*$/.test(v)));
        if (!variables.size) return;
        const found = /* @__PURE__ */ new Map(), rows = read.all(record.method, site.line);
        if (rows.length > 400) {
          limits.partial = true;
          return;
        }
        for (const { raw } of rows) {
          const f = JSON.parse(raw);
          if (f.kind !== "transformation" || f.textTruncated) continue;
          const m = /^(?:[\w$.<>]+\s+)*([a-zA-Z_$][\w$]*)\s*=(?!=)\s*(.+?);?$/s.exec(f.expression);
          if (!m || !variables.has(m[1])) continue;
          found.set(m[1], found.has(m[1]) ? null : { ...locate(a, f, origin), expression: clip(m[2]) });
        }
        if (!site.inputs.Statement || Object.keys(site.inputs).length > 1) {
          const params = JSON.parse(symbol.get(record.method)?.raw || "null")?.parameters || [];
          const incoming = params.filter((p) => p.index > 0 && variables.has(p.name) && !found.has(p.name));
          if (incoming.length) {
            const parents = caller.all(record.method);
            if (parents.length === 1) {
              const c = JSON.parse(parents[0].raw);
              if (!c.targetsTruncated && c.targets?.length === 1 && !c.callbackTargets?.length) for (const p of incoming) {
                const arg = c.arguments?.find((x) => x.index === p.index);
                if (arg?.code) found.set(p.name, { ...locate(a, c, origin), expression: clip(arg.code), caller: true });
              }
            }
          }
        }
        const unique = [...found].filter(([, v]) => v);
        if (unique.length) site.sources = Object.fromEntries(unique);
      };
    }
    function snapshot(analyses, databases, origin, args) {
      const pair = analyses.length === 2, counts = analyses.map(() => ({})), changes = {}, rows = [];
      const limits = {}, bindings = databases.map((db, i) => assignments(analyses[i], db, origin, limits));
      const sides = databases.map((db, i) => records(analyses[i], db, origin, counts[i], !pair, bindings[i]));
      if (!pair) for (const { type, n } of databases[0].prepare("select type,count(*) n from records where type!='port' group by type").all()) counts[0][type] = n;
      let left = pair ? sides[0].next().value : null, right = sides.at(-1).next().value, total = 0;
      const offset = args.offset || 0, limit = 200;
      const sites = analyses.map(() => /* @__PURE__ */ new Map()), unchanged = [];
      const project = (r) => r && { ...r.location, ...Object.fromEntries(Object.entries(r.detail).filter(([k]) => k !== "entityValues").map(([k, v]) => [k, k === "sql" ? v : clip(v)])) };
      const pending = [], sqlContext = [], selected = [], inventories = analyses.map(() => []);
      function compare(before, after) {
        const { category, handler } = after || before;
        if (before && after && JSON.stringify(before.detail) === JSON.stringify(after.detail)) {
          if (category === "port" && after.detail.sql) {
            const { statement, destination } = require_semantic_effects();
            const parsed = statement(after.detail);
            if (parsed && sqlContext.length < 500) {
              sqlContext.push({
                target: destination(after.detail, parsed).target,
                columns: [...parsed.mentions].slice(0, 128),
                handler: clip(handler),
                sql: clip(after.detail.sql),
                before: before.location,
                after: after.location
              });
            } else if (parsed) limits.partial = true;
          }
          if (category === "port" && !/ingress|consume/.test(after.detail.type)) {
            if (unchanged.length < 4e3) unchanged.push([before, after]);
            else limits.partial = true;
          }
          return;
        }
        const change = !pair ? "detected" : !before ? "added" : !after ? "removed" : "changed";
        changes[change] = (changes[change] || 0) + 1;
        if (pair && category !== "port") for (const [i, r] of [before, after].entries()) {
          if (!r) continue;
          const old = sites[i].get(r.method);
          if (!old && sites[i].size >= 3e4) {
            limits.partial = true;
            continue;
          }
          if (!old || old.category === "symbol" || category === "guard" || category === "fact" && old.category === "call") sites[i].set(r.method, { category, ...project(r) });
        }
        if (total++ < offset || rows.length >= limit) return;
        const row = { category, handler: clip(handler), change, before: project(before), after: project(after) };
        rows.push(row);
        if (category === "port") {
          pending.push([row, before, after]);
          if (!pair) selected.push(after);
        }
      }
      while (left || right) {
        const cmp = order(left, right), first = cmp <= 0 ? left : right;
        if (first.category === "port") {
          const same = (r2) => r2 && order({ ...r2, key: [...r2.key.slice(0, -1), first.key.at(-1)] }, first) === 0;
          const l = [], r = [];
          while (same(left)) {
            if (inventories[0].length < limit) inventories[0].push(left);
            l.push(left);
            left = sides[0].next().value;
          }
          while (same(right)) {
            if (pair && inventories[1].length < limit) inventories[1].push(right);
            r.push(right);
            right = sides.at(-1).next().value;
          }
          for (const pair2 of pairPorts(l, r)) compare(...pair2);
        } else {
          compare(cmp <= 0 ? left : null, cmp >= 0 ? right : null);
          if (cmp <= 0) left = sides[0].next().value;
          if (cmp >= 0) right = sides.at(-1).next().value;
        }
      }
      const trace = databases.map((db, i) => tracer(analyses[i], db, origin, sites[i], limits, !pair));
      for (const [row, l, r] of pending) {
        if (l) bindings[0](l, row.before);
        if (r) bindings.at(-1)(r, row.after);
        if (l) row.before.frames = trace[0](l.method);
        if (r) row.after.frames = trace.at(-1)(r.method);
      }
      const impacted = [];
      if (total && pair) for (const [l, r] of unchanged) {
        const before = trace[0](l.method), after = trace[1](r.method);
        if (![...before, ...after].some((f) => f.site)) continue;
        if (impacted.length >= 60) {
          limits.partial = true;
          break;
        }
        const row = { category: "port", handler: r.handler, change: "potential", before: { ...project(l), frames: before }, after: { ...project(r), frames: after } };
        bindings[0](l, row.before);
        bindings[1](r, row.after);
        impacted.push(row);
      }
      const versions = pair ? inventories.map((ports, i) => {
        const state = {}, walk = tracer(analyses[i], databases[i], origin, /* @__PURE__ */ new Map(), state, true);
        const rows2 = [];
        let bytes = 0;
        for (const port of ports) {
          const after = project(port);
          bindings[i](port, after);
          after.frames = walk(port.method);
          const row = { category: "port", handler: clip(port.handler), change: "detected", before: null, after };
          bytes += Buffer.byteLength(JSON.stringify(row));
          if (bytes > 3e6 && rows2.length) break;
          rows2.push(row);
        }
        const total2 = counts[i].port || 0;
        return { rows: rows2, total: total2, nextOffset: rows2.length < total2 ? rows2.length : null, pathsLimited: !!state.partial };
      }) : void 0;
      const listings = analyses.map((a, i) => require_semantic_listing().listing(
        a,
        databases[i],
        pair ? inventories[i].slice(0, versions[i].rows.length) : selected,
        (r) => locate(a, r, origin),
        args.listingSource === true,
        args.testSuggestions === true
      ));
      return {
        listings,
        versions,
        impacted,
        sqlContext,
        pathsLimited: !!limits.partial,
        counts,
        changes,
        rows,
        total,
        offset,
        nextOffset: offset + limit < total ? offset + limit : null,
        gaps: [],
        truncated: databases.some((db) => JSON.parse(db.prepare("select value from metadata where key='coverage'").get().value).summary.truncated)
      };
    }
    module2.exports = { snapshot };
  }
});

// lib/semantic-flow-plan.js
var require_semantic_flow_plan = __commonJS({
  "lib/semantic-flow-plan.js"(exports2, module2) {
    var bound = (n, fallback, min, max) => Number.isInteger(n) ? Math.max(min, Math.min(max, n)) : fallback;
    var INGRESS = ["http-ingress", "kafka-consume", "scheduled"];
    function plan(graph, args, base) {
      if (args.to || args.cursor || args.from?.parameter !== void 0 || args.from?.argument !== void 0) throw Error("flowmap maps whole entry methods; use from/target without parameter/argument, to or cursor");
      const revisions = /* @__PURE__ */ new Map(), setterReceivers = /* @__PURE__ */ new Map();
      for (const a of graph.byAnalysis.values()) for (const s of a.sources || a.manifest?.sources || [a]) {
        const previous = revisions.get(s.repo), revision = JSON.stringify([s.sha, s.sourceDigest]);
        if (previous && previous !== revision) throw Error("flowmap requires one retained source snapshot per repository; map branches independently");
        revisions.set(s.repo, revision);
      }
      const selector = args.from || args.target, selected = selector ? graph.select(selector) : graph.ports.filter((p) => INGRESS.includes(p.portType));
      let entries = [...new Map(selected.flatMap((n) => n.kind === "method" ? [n] : n.kind === "port" && INGRESS.includes(n.portType) && n.handlerCandidates.length === 1 ? n.handlerCandidates.map((id) => graph.nodes.get(id)).filter(Boolean) : []).map((n) => [n.id, n])).values()];
      if (selector && entries.length > 1) {
        base.ambiguity.push({ selector, candidates: entries.map((n) => ({ id: n.id, signature: n.signature, file: n.file, line: n.line })) });
        base.gaps.push({ kind: "entry-ambiguous", detail: "Select one exact method signature or port; overloaded entry methods are not merged" });
        entries = [];
      }
      if (!entries.length) base.gaps.push({ kind: "entry-not-found", detail: 'No uniquely bound entry method. Select from:{kind:"method",signature:\u2026} using semantic_search, or bind an ingress passport port. Methods with no callers are not assumed to be public entries.' });
      const maxMethods = bound(args.maxMethods, 20, 1, 40), maxStates = bound(args.maxStates, 180, 20, 400), maxDepth = bound(args.maxHops, 8, 1, 30), methods = [], calls = [], seen = /* @__PURE__ */ new Set(), queue = entries.map((n) => ({ n, depth: 0 }));
      while (queue.length && methods.length < maxMethods) {
        const { n, depth } = queue.shift();
        if (seen.has(n.id)) continue;
        seen.add(n.id);
        methods.push(n);
        graph.loadCalls(n, setterReceivers);
        for (const edge of graph.adjacency.get(n.id) || []) {
          const target = graph.nodes.get(edge.to);
          if (target?.kind !== "method" || edge.proof !== "call-reachability") continue;
          calls.push(edge);
          if (depth < maxDepth) queue.push({ n: target, depth: depth + 1 });
          else if (!seen.has(target.id)) base.gaps.push({ kind: "method-depth-budget", symbol: target.id, detail: "Callee body lies outside the selected method depth" });
        }
      }
      if (queue.some((item) => !seen.has(item.n.id))) base.gaps.push({ kind: "method-budget", detail: `Map includes at most ${maxMethods} reachable methods; narrow the entry or increase maxMethods` });
      if (base.gaps.some((g) => ["method-budget", "method-depth-budget"].includes(g.kind))) base.truncated = true;
      const ports = graph.ports.filter((p) => p.handlerCandidates.some((id) => seen.has(id)));
      base.flowPlan = { methods, entries: entries.filter((n) => seen.has(n.id)).map((n) => n.id), calls, ports, maxStates, setterReceivers };
      base.proof = { kind: "entry-exit-state-map", status: entries.length ? "requires-deep-query" : "unavailable", feasibility: "unknown", runtime: "unknown", behaviorVerified: false };
      base.mode = "dataflow";
    }
    module2.exports = { plan };
  }
});

// lib/semantic-query-engine.js
var require_semantic_query_engine = __commonJS({
  "lib/semantic-query-engine.js"(exports2, module2) {
    var fs = require("fs");
    var path = require("path");
    var crypto = require("crypto");
    var readline = require("readline");
    var { DatabaseSync } = require("node:sqlite");
    var INDEX_VERSION = "dt.semantic.navigation/v5";
    var digest = (value) => crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
    var bounded = (value, fallback, min, max) => Number.isInteger(value) ? Math.max(min, Math.min(max, value)) : fallback;
    var identity = (a, symbol) => require_semantic_identity().code(a.repo, a.revisionKey || a.sha, symbol);
    var sources = (a) => a.sources || a.manifest?.sources || [{ repo: a.repo, sha: a.sha, revisionKey: a.workspace ? `${a.revisionKey}+source:${a.sourceDigest}` : a.revisionKey, sourceDigest: a.sourceDigest, prefix: "" }];
    function origin(a, file = "") {
      const matches = sources(a).filter((s) => !s.prefix || file === s.prefix || file.startsWith(s.prefix.replace(/\/$/, "") + "/")).sort((x, y) => (y.prefix || "").length - (x.prefix || "").length);
      const source = matches[0] || a, prefix = (source.prefix || "").replace(/\/$/, "");
      return { ...source, repo: source.repo || a.repo, sha: source.sha || a.sha, revisionKey: source.revisionKey || source.sha || a.revisionKey, file: prefix && file.startsWith(prefix + "/") ? file.slice(prefix.length + 1) : file };
    }
    var stamp = (file) => {
      const s = fs.statSync(file);
      return `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;
    };
    async function index(a) {
      const source = path.join(a.dir, "projection.jsonl"), target = path.join(a.dir, "navigation.sqlite");
      if (fs.lstatSync(source).isSymbolicLink() || fs.statSync(source).size > 256 * 1048576) throw Error("Semantic projection is a symlink or exceeds the 256 MiB reader budget");
      const repositories = path.join(a.dir, "repositories.json"), transports = path.join(a.dir, "transports.json");
      const signature = stamp(source);
      const identityKey = INDEX_VERSION + ":" + signature + (fs.existsSync(repositories) ? ":" + stamp(repositories) : "") + (fs.existsSync(transports) ? ":" + stamp(transports) : "");
      try {
        const existing = new DatabaseSync(target, { readOnly: true });
        const meta = existing.prepare("select value from metadata where key=?").get("identity");
        if (meta?.value === identityKey) return existing;
        existing.close();
      } catch {
      }
      const temporary = target + "." + process.pid + "." + crypto.randomBytes(6).toString("hex") + ".tmp", db = new DatabaseSync(temporary);
      try {
        db.exec("PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; create table records (type text,id text,name text,full_name text,signature text,file text,line integer,method text,raw text); create table targets (call_id text,target_id text); create table metadata (key text primary key,value text); BEGIN");
        const put = db.prepare("insert into records values(?,?,?,?,?,?,?,?,?)"), targetPut = db.prepare("insert into targets values(?,?)");
        let count = 0, meta = {}, summary = {};
        for await (const line of readline.createInterface({ input: fs.createReadStream(source, { encoding: "utf8", highWaterMark: 65536 }), crlfDelay: Infinity })) {
          if (!line.trim()) continue;
          if (Buffer.byteLength(line) > 262144) throw Error("Semantic projection record exceeds 256 KiB");
          if (++count > 1e6) throw Error("Semantic projection exceeds one million records");
          let r;
          try {
            r = JSON.parse(line);
          } catch {
            throw Error("Semantic projection contains malformed NDJSON");
          }
          if (r.type === "meta") {
            meta = r;
            continue;
          }
          if (r.type === "summary") {
            summary = r;
            continue;
          }
          if (!["symbol", "call", "guard", "port", "type", "fact"].includes(r.type)) continue;
          put.run(r.type, String(r.id), r.name || "", r.fullName || r.methodFullName || "", r.signature || "", r.file || "", r.line || 0, String(r.caller || r.method || ""), line);
          if (r.type === "call") for (const id of (r.targets || []).slice(0, 20)) targetPut.run(String(r.id), String(id));
        }
        if (meta.protocol !== "dt.semantic.projection/v1") throw Error("Semantic projection protocol is missing or unsupported");
        if (!Object.keys(summary).length) throw Error("Semantic projection final summary is missing; incomplete artifacts are not queryable");
        db.prepare("insert into metadata values(?,?)").run("identity", identityKey);
        db.prepare("insert into metadata values(?,?)").run("coverage", JSON.stringify({ meta, summary }));
        db.exec("create unique index record_identity on records(type,id); create index symbols_fullname on records(type,full_name); create index symbols_name on records(type,name); create index symbols_file on records(type,file,line); create index records_method on records(type,method); create index call_targets on targets(target_id,call_id); create index call_targets_forward on targets(call_id,target_id);");
        require_semantic_transport().enrich(db, put, fs.existsSync(transports) ? JSON.parse(fs.readFileSync(transports, "utf8")) : []);
        if (fs.existsSync(repositories)) {
          const facts = JSON.parse(fs.readFileSync(repositories, "utf8"));
          const resolve = require_semantic_repository().resolver(facts);
          const owners = new Set(facts.filter((f) => f.queries).map((f) => f.owner));
          const target2 = db.prepare("select raw from records where type='symbol' and id=?");
          const exactTarget = db.prepare("select raw from records where type='symbol' and full_name=? limit 2");
          const calls = db.prepare("select raw from records where type='call' and name not like '<%'");
          for (const row of calls.iterate()) {
            const call = JSON.parse(row.raw);
            if (call.targetsTruncated || call.targets?.length > 1 || call.callbackTargets?.length) continue;
            let method = call.targets?.length ? parse(target2.get(String(call.targets[0]))) : null;
            if (!method && !owners.has(call.methodFullName?.split(":")[0].split(".").slice(0, -1).join("."))) continue;
            if (!method && call.methodFullName && !/<unknown|<unresolved/.test(call.methodFullName)) {
              const exact = exactTarget.all(call.methodFullName);
              if (exact.length > 1) continue;
              method = parse(exact[0]);
            }
            for (const port of resolve(call, method)) put.run("port", port.id, "", "", "", port.file, port.line, String(port.method), JSON.stringify(port));
          }
        }
        db.exec("COMMIT");
        db.close();
        if (stamp(source) !== signature) throw Error("Projection changed while indexing");
        fs.renameSync(temporary, target);
        return new DatabaseSync(target, { readOnly: true });
      } catch (e) {
        try {
          db.close();
        } catch {
        }
        fs.rmSync(temporary, { force: true });
        throw e;
      }
    }
    var parse = (row) => row ? JSON.parse(row.raw) : null;
    var rows = (db, sql, args = []) => db.prepare(sql).all(...args).map(parse);
    function createGraph(analyses, databases, options) {
      const byAnalysis = new Map(analyses.map((a, i) => [a.id, { ...a, db: databases[i] }])), nodes = /* @__PURE__ */ new Map(), adjacency = /* @__PURE__ */ new Map(), reverse = /* @__PURE__ */ new Map(), ambiguities = [], gaps = [];
      const receiverDispatch = [], excludedMethods = /* @__PURE__ */ new Set(), explicitMethods = /* @__PURE__ */ new Set();
      let edgeCount = 0, graphTruncated = false;
      const deadline = Date.now() + bounded(options.budgetMs, 5e3, 100, 3e4);
      const bindings = [...new Map(analyses.flatMap((a) => a.bindings || a.manifest?.dependencies || []).concat(options.bindings || []).map((b) => [digest(b), b])).values()];
      const link = (from, to, kind, evidence, extra = {}) => {
        if (edgeCount >= 4e4 || Date.now() > deadline) {
          graphTruncated = true;
          return null;
        }
        edgeCount++;
        const edge = { id: digest([from, to, kind, evidence]).slice(0, 24), from, to, kind, evidence, ...extra };
        if (!adjacency.has(from)) adjacency.set(from, []);
        if (!reverse.has(to)) reverse.set(to, []);
        adjacency.get(from).push(edge);
        reverse.get(to).push(edge);
        return edge;
      };
      function frameSource(a, source) {
        const library = a.repo !== source.repo;
        return {
          library,
          service: library ? void 0 : a.service,
          workspace: !library && a.workspace,
          revisionKey: a.workspace && !library ? void 0 : source.revisionKey
        };
      }
      function symbol(a, r) {
        const source = origin(a, r.file);
        if (nodes.size >= 2e4) throw Object.assign(Error("Semantic navigation reached its 20000-node budget; narrow the selected symbols or revisions"), { code: "DT_SEMANTIC_QUERY_BUDGET" });
        const key = (r.fullName || `${r.file}:${r.line}:${r.name}:${r.signature}`) + (/<unresolved|<unknown/.test(r.fullName || "") ? "#dt-source=" + JSON.stringify([source.file, r.line, r.signature]) : ""), id = identity(source, key);
        if (nodes.has(id)) return nodes.get(id);
        const n = { id, kind: "method", ...frameSource(a, source), name: r.name, signature: r.fullName || r.signature, methodSignature: r.signature, bridgeSignatures: r.bridgeSignatures, file: source.file, projectionFile: r.file, line: r.line, endLine: r.endLine, repo: source.repo, sha: source.sha, analysisId: a.id, locator: { analysisId: a.id, generation: a.manifest?.generation || a.id, nodeId: String(r.id) }, parameters: r.parameters || [], returnId: r.returnId, returnType: r.returnType, owner: r.owner && r.owner !== "<empty>" ? r.owner : (r.fullName || "").split(":")[0].split(".").slice(0, -1).join("."), abstract: r.abstract, bodyDigest: r.bodyDigest, coverage: "static-cpg" };
        nodes.set(id, n);
        return n;
      }
      function local(a, id) {
        const r = parse(a.db.prepare("select raw from records where type=? and id=?").get("symbol", String(id)));
        return r ? symbol(a, r) : null;
      }
      function callNode(a, r) {
        const source = origin(a, r.file), id = identity(source, `call:${source.file}:${r.line}:${r.column || 0}:${r.name}:${r.id}`);
        if (nodes.has(id)) return nodes.get(id);
        const node = { id, kind: "call", ...frameSource(a, source), name: r.name, signature: r.methodFullName, file: source.file, projectionFile: r.file, line: r.line, column: r.column, code: r.code, analysisId: a.id, repo: source.repo, sha: source.sha, arguments: r.arguments || [], locator: { analysisId: a.id, generation: a.id, nodeId: String(r.id) } };
        nodes.set(id, node);
        const caller = local(a, r.caller);
        if (caller) link(caller.id, id, "call-site", { origin: "joern", analysisId: a.id, repo: source.repo, sha: source.sha, file: source.file, line: r.line, nodeId: r.id }, { certainty: "static", proof: "call-reachability" });
        return node;
      }
      const selectSymbols = (a, selector = {}, limit = 201) => {
        const conditions = ["type='symbol'"], params = [];
        if (selector.id) {
          const parsed = require_semantic_identity().parseCode(selector.id);
          if (parsed) {
            if (!sources(a).some((source) => source.repo === parsed.repo && [source.revisionKey, source.sha].includes(parsed.revision))) return [];
            conditions.push("full_name=?");
            params.push(parsed.symbol.split("#dt-source=")[0]);
          } else {
            conditions.push("id=?");
            params.push(String(selector.id));
          }
        }
        if (selector.name) {
          conditions.push("name=?");
          params.push(selector.name);
        }
        if (selector.signature) {
          conditions.push("(full_name=? or signature=?)");
          params.push(selector.signature, selector.signature);
        }
        if (selector.file) {
          const files = [selector.file, ...sources(a).filter((s) => (!selector.repo || s.repo === selector.repo) && (!selector.sha || s.sha === selector.sha)).map((s) => s.prefix ? s.prefix.replace(/\/$/, "") + "/" + selector.file : selector.file)];
          conditions.push("file in (" + files.map(() => "?").join(",") + ")");
          params.push(...files);
        }
        if (selector.line) {
          conditions.push("line<=?");
          params.push(selector.line);
        }
        params.push(limit);
        return rows(a.db, `select raw from records where ${conditions.join(" and ")} order by file,line,id limit ?`, params).filter((r) => !selector.line || !r.endLine || r.endLine >= selector.line).map((r) => symbol(a, r)).filter((n) => (!selector.repo || selector.repo === n.repo) && (!selector.sha || selector.sha === n.sha) && (!selector.id || !selector.id.startsWith("code:") || n.id === selector.id));
      };
      function belongs(a, selector) {
        return (!selector.analysisId || selector.analysisId === a.id) && sources(a).some((s) => (!selector.repo || selector.repo === s.repo) && (!selector.sha || selector.sha === s.sha));
      }
      const portRows = [];
      for (const a of byAnalysis.values()) {
        const detectedPorts = rows(a.db, "select raw from records where type='port' limit 10001");
        for (const r of detectedPorts) {
          if (portRows.length >= 1e4) {
            gaps.push({ kind: "port-budget", detail: "Port overlay navigation was capped at 10000 records" });
            break;
          }
          portRows.push({ analysis: a, raw: r, detected: true });
        }
        for (const p of (a.ports || []).concat(options.ports || []).filter((p2) => sources(a).some((s) => (!p2.repo || p2.repo === s.repo) && (!p2.revision || p2.revision === s.sha)))) portRows.push({ analysis: a, raw: p });
      }
      const ports = [], repositoryCalls = /* @__PURE__ */ new Set(), transportCalls = /* @__PURE__ */ new Set();
      for (const { analysis: a, raw: p, detected } of portRows) {
        if (p.disabled || p.enabled === false) continue;
        const type = p.portType || p.type, handler = p.handler || {}, boundary = p.boundary || {};
        const exact = detected || Boolean(handler.signature && handler.file && handler.line && sources(a).some((s) => handler.repo === s.repo && handler.revision === s.sha));
        const matched = detected ? local(a, p.method) ? [local(a, p.method)] : [] : exact ? selectSymbols(a, { repo: handler.repo, sha: handler.revision, signature: handler.signature, file: handler.file, line: handler.line }, 3) : [];
        let callId = detected ? p.call || null : null;
        if (!callId && exact && matched.length === 1 && handler.call) {
          const selector = handler.call, files = [selector.file || handler.file, ...sources(a).filter((s) => s.repo === handler.repo && s.sha === handler.revision).map((s) => s.prefix ? s.prefix.replace(/\/$/, "") + "/" + (selector.file || handler.file) : selector.file || handler.file)], conditions = ["type='call'", "line=?", "file in (" + files.map(() => "?").join(",") + ")"], values = [selector.line, ...files];
          if (selector.name) {
            conditions.push("name=?");
            values.push(selector.name);
          }
          if (selector.signature) {
            conditions.push("full_name=?");
            values.push(selector.signature);
          }
          const found = rows(a.db, `select raw from records where ${conditions.join(" and ")} limit 101`, values), calls = found.filter((r) => (selector.column == null || r.column === selector.column) && matched.some((n) => n.locator.nodeId === String(r.caller)));
          if (calls.length === 1 && found.length <= 100) callId = String(calls[0].id);
          else gaps.push({ kind: "port-call-binding", port: p.id, detail: "Explicit port call location is missing or ambiguous" });
        }
        const source = origin(a, p.file), id = "port:" + digest([a.id, p.id, type, p.service, p.env, p.repo, p.revision]).slice(0, 24), port = { id, kind: "port", revisionKey: matched[0]?.revisionKey, workspace: matched[0]?.workspace, portType: type, name: p.id, analysisId: a.id, repo: p.repo || matched[0]?.repo || source.repo, sha: p.revision || matched[0]?.sha || source.sha, env: Object.hasOwn(p, "env") ? p.env : a.env || a.manifest?.env || null, service: p.service || a.service || a.manifest?.service || null, boundary, evidence: p.evidence || { origin: "detected", code: p.code, repo: source.repo, sha: source.sha, file: source.file, line: p.line }, certainty: detected ? "candidate" : p.evidence?.origin === "manual" ? "declared" : "detected", file: handler.file || source.file, line: handler.line || p.line, handlerCandidates: matched.map((n) => n.id), callId, mappings: p.mappings || [], gaps: p.gaps || [] };
        if (detected && /^(kafka|http)-/.test(type) && matched.length === 1) {
          port.handlerName = matched[0].name;
          port.library = matched[0].library;
          if (callId) {
            port.evidence = { ...port.evidence, nodeId: String(callId) };
            transportCalls.add(a.id + ":" + callId);
          }
        }
        if (detected && p.repository && matched.length === 1) {
          const declaration = origin(a, p.repository.file);
          const mapping = p.repository.mapping && origin(a, p.repository.mapping.file);
          port.evidence = {
            ...p.repository,
            ...frameSource(a, declaration),
            repo: declaration.repo,
            sha: declaration.sha,
            file: declaration.file,
            nodeId: callId,
            mapping: mapping && { ...p.repository.mapping, ...frameSource(a, mapping), repo: mapping.repo, sha: mapping.sha, file: mapping.file },
            runtime: "unverified"
          };
          repositoryCalls.add(a.id + ":" + callId);
          link(matched[0].id, id, "repository-access", port.evidence, { certainty: "candidate", proof: "repository-mapping" });
        }
        nodes.set(id, port);
        ports.push(port);
        if (!exact || matched.length !== 1) {
          gaps.push({ kind: "port-handler", port: id, detail: exact ? "Handler is missing or ambiguous" : "Exact repo/revision/signature/file/line handler binding is incomplete" });
          if (matched.length > 1) ambiguities.push({ selector: handler, candidates: matched.map((n) => n.id) });
          continue;
        }
        if (detected && p.repository && type === "db-write") continue;
        const inbound = ["http-ingress", "kafka-consume", "scheduled", "db-read"].includes(type);
        link(inbound ? id : matched[0].id, inbound ? matched[0].id : id, type === "db-read" ? "data-read" : type === "db-write" ? "data-write" : "port-handler", port.evidence, { certainty: port.certainty, proof: detected ? "candidate" : "declared" });
      }
      const complete = (v) => v !== null && v !== void 0 && v !== "";
      const consumers = ports.filter((q) => q.portType === "kafka-consume" && complete(q.boundary.cluster));
      const controllers = ports.filter((q) => q.portType === "http-ingress" && typeof q.boundary.base_path === "string");
      for (const p of ports) {
        const b = p.boundary;
        if (["db-read", "db-write"].includes(p.portType) && [p.env, b.db, b.schema, b.table].every(complete)) {
          const resourceId = require_semantic_identity().pg("table", p.env, b.db, require_semantic_identity().qualified(b.schema, b.table));
          if (!nodes.has(resourceId)) nodes.set(resourceId, { id: resourceId, kind: "table", env: p.env, db: b.db, schema: b.schema, name: b.table });
          link(p.portType === "db-read" ? resourceId : p.id, p.portType === "db-read" ? p.id : resourceId, p.portType, p.evidence, { certainty: p.certainty, nature: "data-dependency", controlTrigger: false, mappings: p.mappings });
        }
        if (p.portType === "kafka-produce" && complete(b.cluster)) for (const q of consumers) {
          const c = q.boundary;
          if (![p.env, b.cluster, b.topic, q.env, c.cluster, c.topic].every(complete)) continue;
          if (p.env === q.env && b.cluster === c.cluster && b.topic === c.topic) link(p.id, q.id, "kafka-transport", { producer: p.evidence, consumer: q.evidence }, { certainty: "declared", nature: "asynchronous", mappings: [...p.mappings, ...q.mappings], schemaCompatible: complete(b.schema) && complete(c.schema) && complete(b.schema_version) && complete(c.schema_version) && b.schema === c.schema && b.schema_version === c.schema_version, proof: "boundary-candidate" });
        }
        if (p.portType === "http-egress" && typeof b.base_path === "string") for (const q of controllers) {
          const c = q.boundary;
          if (![p.env, q.env, b.method, c.method, b.path, c.path].every(complete) || p.env !== q.env || b.method.toUpperCase() !== c.method.toUpperCase()) continue;
          const target = complete(b.target_service) && b.target_service === q.service, host = complete(b.host) && b.host === c.host;
          if (!target && !host) continue;
          if (complete(b.host) && complete(c.host) && b.host !== c.host) continue;
          if (typeof b.base_path !== "string" || typeof c.base_path !== "string") continue;
          if ((b.base_path + b.path).replace(/\/{2,}/g, "/") !== (c.base_path + c.path).replace(/\/{2,}/g, "/")) continue;
          link(p.id, q.id, "http-transport", { client: p.evidence, server: q.evidence }, { certainty: "declared", mappings: [...p.mappings, ...q.mappings], proof: "boundary-candidate" });
        }
      }
      const loaded = /* @__PURE__ */ new Set();
      function loadCalls(node, setterReceivers) {
        if (loaded.has(node.id)) return;
        loaded.add(node.id);
        if (node.kind === "call") {
          const a2 = byAnalysis.get(node.analysisId), record = parse(a2.db.prepare("select raw from records where type='call' and id=?").get(node.locator.nodeId)), caller = record && local(a2, record.caller);
          if (caller) {
            loadCalls(caller);
            for (const edge of adjacency.get(caller.id) || []) if (String(edge.evidence?.nodeId) === node.locator.nodeId && edge.to !== node.id) link(node.id, edge.to, "call-target", edge.evidence, { certainty: edge.certainty, proof: "call-reachability" });
          }
          return;
        }
        if (node.kind !== "method") return;
        const a = byAnalysis.get(node.analysisId);
        if (!a) return;
        const calls = rows(a.db, "select raw from records where type='call' and method=? limit 2001", [node.locator.nodeId]);
        if (calls.length > 2e3) gaps.push({ kind: "call-budget", symbol: node.id, detail: "At most 2000 call sites per method" });
        for (const call of calls.slice(0, 2e3)) {
          if (edgeCount >= 4e4 || Date.now() > deadline) {
            graphTruncated = true;
            break;
          }
          if (setterReceivers instanceof Map && /^set[A-Z]/.test(call.name)) {
            const receiver = call.arguments?.find((arg) => arg.index === 0)?.code;
            if (receiver && receiver.length <= 256 && /^[\w$]+(?:\.[\w$]+(?:\(\))?|\[\d+\])*$/.test(receiver)) setterReceivers.set(a.id + ":" + call.id, receiver);
          }
          let targets = (call.targets || []).map((id) => local(a, id)).filter(Boolean), binding = null, resolution = "native-call-edge";
          if (!targets.length && call.methodFullName && !/<unresolved|<unknown/.test(call.methodFullName)) {
            targets = rows(a.db, "select raw from records where type='symbol' and full_name=? limit 21", [call.methodFullName]).map((r) => symbol(a, r));
            resolution = "exact-signature-candidate";
          }
          if (!targets.length && call.methodFullName) for (const dependency of bindings) {
            if (dependency.exact === false || dependency.evidence === "approximate" || /<unresolved|<unknown/.test(call.methodFullName) || dependency.fromRepo !== node.repo || dependency.fromSha !== node.sha || !dependency.toRepo || !/^[a-f0-9]{40}$/i.test(dependency.toSha || "")) continue;
            for (const target of byAnalysis.values()) if (sources(target).some((s) => s.repo === dependency.toRepo && s.sha === dependency.toSha)) {
              const matches = rows(target.db, "select raw from records where type='symbol' and full_name=? limit 21", [call.methodFullName]);
              if (matches.length) {
                targets.push(...matches.map((r) => symbol(target, r)).filter((n) => n.repo === dependency.toRepo && n.sha === dependency.toSha));
                binding = dependency;
              }
            }
          }
          if (!targets.length && options.receiver && call.arguments?.some((arg) => arg.index === 0 && ["this", "super"].includes(arg.code))) {
            const found = require_semantic_path_context().inherited({ byAnalysis, nodes, ambiguities: [], gaps: [], symbol, selectSymbols }, { kind: "method", name: call.name, receiver: options.receiver, analysisId: a.id }).filter((n) => n.parameters.filter((p) => p.index > 0).length === (call.arguments || []).filter((p) => p.index > 0).length);
            if (found.length === 1) {
              targets = found;
              resolution = "retained-inherited-this-candidate";
            }
          }
          targets = [...new Map(targets.map((target) => [target.id, target])).values()];
          const callbacks = new Set(call.callbackTargets || []);
          if (callbacks.size) {
            gaps.push({
              kind: "dispatch-runtime-unknown",
              analysisId: a.id,
              name: call.name,
              file: origin(a, call.file).file,
              line: call.line,
              detail: "Retained subtype dispatch is a static candidate. Spring bean selection, profiles and proxies are unverified."
            });
          }
          if (options.receiver && call.dispatch === "DYNAMIC_DISPATCH") {
            const h = require_semantic_path_context().hierarchy(a, options.receiver), levels = new Map(h.levels.filter((l) => l.type).map((l) => [l.name, l.depth])), isThis = call.arguments?.some((arg) => arg.index === 0 && ["this", "super"].includes(arg.code));
            if (isThis && levels.has(node.owner) && targets.some((t) => levels.has(t.owner))) {
              const valid = targets.filter((t) => levels.has(t.owner)), depth = Math.min(...valid.map((t) => levels.get(t.owner))), selected = valid.filter((t) => levels.get(t.owner) === depth);
              receiverDispatch.push({ callId: String(call.id), targets: selected.map((t) => t.locator.nodeId), status: "declared-this-dispatch", receiver: options.receiver });
              for (const t of targets) if (!selected.some((s) => s.id === t.id)) excludedMethods.add(t.locator.nodeId);
              targets = selected;
            } else for (const t of targets) explicitMethods.add(t.locator.nodeId);
          }
          const callSource = origin(a, call.file);
          const executable = targets.filter((t) => !t.abstract);
          const alternatives = executable.length ? executable : targets;
          if (alternatives.length > 1) ambiguities.push({ call: { analysisId: a.id, nodeId: call.id, repo: callSource.repo, sha: callSource.sha, file: callSource.file, line: call.line }, candidates: alternatives.map((t) => t.id) });
          const boundaryCall = repositoryCalls.has(a.id + ":" + call.id) || transportCalls.has(a.id + ":" + call.id);
          if (!boundaryCall && targets.length && !executable.length && call.dispatch === "DYNAMIC_DISPATCH") gaps.push({ kind: "unresolved-dispatch", analysisId: a.id, repo: callSource.repo, file: callSource.file, line: call.line, name: call.name, detail: "Only an abstract target was retained. Check the concrete handler and exact service/library revisions." });
          if (!boundaryCall && !targets.length && !call.name.startsWith("<operator>")) gaps.push({ kind: "unresolved-call", analysisId: a.id, repo: callSource.repo, sha: callSource.sha, file: callSource.file, line: call.line, name: call.name, methodFullName: call.methodFullName });
          for (const target of targets.slice(0, 20)) {
            const callback = callbacks.has(target.locator.nodeId);
            link(node.id, target.id, callback ? "virtual-dispatch" : binding ? "exact-library-call" : resolution === "native-call-edge" ? "call" : "signature-call", { origin: "joern", resolution: callback ? "retained-subtype" : resolution, analysisId: a.id, nodeId: call.id, repo: callSource.repo, sha: callSource.sha, file: callSource.file, line: call.line, code: call.code, ...binding ? { dependency: binding } : {} }, { certainty: alternatives.length > 1 ? "ambiguous" : callback ? "candidate" : resolution === "native-call-edge" ? "static" : "candidate", proof: "call-reachability", arguments: call.arguments });
          }
        }
      }
      function incoming(node) {
        for (const a of byAnalysis.values()) {
          let matches = [];
          if (node.analysisId === a.id) matches = rows(a.db, "select r.raw from records r join targets t on t.call_id=r.id where r.type='call' and t.target_id=? limit 2001", [node.locator?.nodeId || ""]);
          for (const b of bindings) if (b.exact !== false && b.evidence !== "approximate" && sources(a).some((s) => b.fromRepo === s.repo && b.fromSha === s.sha) && b.toRepo === node.repo && b.toSha === node.sha) matches.push(...rows(a.db, "select raw from records where type='call' and full_name=? limit 2001", [node.signature]));
          for (const call of matches.slice(0, 2e3)) {
            const caller = local(a, call.caller);
            if (caller) loadCalls(caller);
          }
        }
        return reverse.get(node.id) || [];
      }
      function select(selector = {}) {
        const selected = [];
        if (selector.receiver) return require_semantic_path_context().inherited({ byAnalysis, nodes, ambiguities, gaps, symbol, selectSymbols }, selector);
        for (const a of byAnalysis.values()) if (belongs(a, selector) && (!selector.kind || ["method", "symbol", "function"].includes(selector.kind)) && !["topic", "route", "cluster", "db", "schema", "service"].some((k) => selector[k])) selected.push(...selectSymbols(a, selector));
        if (selector.kind === "call") {
          for (const a of byAnalysis.values()) if (belongs(a, selector)) {
            const conditions = ["type='call'"], values = [];
            if (selector.id) {
              conditions.push("id=?");
              values.push(String(selector.id));
            }
            if (selector.name) {
              conditions.push("name=?");
              values.push(selector.name);
            }
            if (selector.signature) {
              conditions.push("full_name=?");
              values.push(selector.signature);
            }
            if (selector.file) {
              const files = [selector.file, ...sources(a).filter((s) => (!selector.repo || s.repo === selector.repo) && (!selector.sha || s.sha === selector.sha)).map((s) => s.prefix ? s.prefix.replace(/\/$/, "") + "/" + selector.file : selector.file)];
              conditions.push("file in (" + files.map(() => "?").join(",") + ")");
              values.push(...files);
            }
            if (selector.line) {
              conditions.push("line=?");
              values.push(selector.line);
            }
            for (const call of rows(a.db, `select raw from records where ${conditions.join(" and ")} limit 201`, values)) {
              const source = origin(a, call.file);
              if ((!selector.repo || selector.repo === source.repo) && (!selector.sha || selector.sha === source.sha) && (selector.column == null || selector.column === call.column)) selected.push(callNode(a, call));
            }
          }
        }
        if (selector.id && nodes.has(selector.id)) selected.push(nodes.get(selector.id));
        for (const n of nodes.values()) if ((selector.id || selector.kind && !["method", "symbol", "function"].includes(selector.kind) || ["topic", "route", "cluster", "db", "schema", "service"].some((k) => selector[k])) && n.kind !== "method" && (!selector.id || selector.id === n.id) && (!selector.kind || selector.kind === n.kind || selector.kind === n.portType || selector.kind === "topic" && n.portType?.startsWith("kafka-")) && (!selector.name || selector.name === n.name || selector.name === n.boundary?.topic || selector.name === n.boundary?.table || selector.name === n.boundary?.path || selector.name === n.handlerName) && (!selector.analysisId || selector.analysisId === n.analysisId) && (!selector.file || selector.file === n.file) && (!selector.line || selector.line === n.line) && (!selector.env || selector.env === n.env) && (!selector.service || selector.service === n.service) && (!selector.cluster || selector.cluster === n.boundary?.cluster) && (!selector.db || selector.db === n.db || selector.db === n.boundary?.db) && (!selector.schema || selector.schema === n.schema || selector.schema === n.boundary?.schema) && (!selector.topic || selector.topic === n.boundary?.topic) && (!selector.route || selector.route === n.boundary?.path) && (!selector.method || selector.method === n.boundary?.method || selector.method === n.boundary?.operation) && (!selector.repo || selector.repo === n.repo) && (!selector.sha || selector.sha === n.sha)) selected.push(n);
        return [...new Map(selected.map((n) => [n.id, n])).values()];
      }
      return { byAnalysis, nodes, ports, gaps, ambiguities, bindings, select, loadCalls, incoming, adjacency, reverse, local, symbol, callNode, selectSymbols, receiverConstraints: () => ({ receiver: options.receiver, dispatch: receiverDispatch, excludedMethodIds: [...excludedMethods].filter((id) => !explicitMethods.has(id)).slice(0, 100), unsafe: [...excludedMethods].some((id) => explicitMethods.has(id)) }), truncated: () => graphTruncated };
    }
    function planComposition(graph, path2, args) {
      const segments = [], boundaries = [], gaps = [];
      let source = null;
      const localIds = (node, isSource) => {
        if (!node) return [];
        if (node.kind === "method") return isSource ? (node.parameters || []).filter((p) => p.index > 0 && (node.id !== path2.nodes[0]?.id || !args.from?.parameter || p.name === args.from.parameter || p.index === args.from.parameter)).map((p) => String(p.id)) : node.returnId ? [String(node.returnId)] : [];
        if (node.kind === "call") return isSource ? [node.locator.nodeId] : (node.arguments || []).filter((a) => a.index > 0).map((a) => String(a.id));
        if (node.kind === "port") {
          const a = graph.byAnalysis.get(node.analysisId);
          if (node.callId) {
            const c = parse(a.db.prepare("select raw from records where type='call' and id=?").get(String(node.callId)));
            return c ? isSource ? [String(c.id)] : (c.arguments || []).filter((a2) => a2.index > 0).map((a2) => String(a2.id)) : [];
          }
          if (isSource && ["http-ingress", "kafka-consume"].includes(node.portType)) return node.handlerCandidates.flatMap((id) => localIds(graph.nodes.get(id), true));
        }
        return [];
      };
      const append = (start, end, override) => {
        const fromNodeIds = localIds(start, true), toNodeIds = override || localIds(end, false), analysisId = start?.analysisId;
        const segment = { id: "segment:" + digest([analysisId, fromNodeIds, toNodeIds]).slice(0, 24), analysisId, from: start?.id, to: end?.id, fromNodeIds, toNodeIds, status: "pending" };
        if (!analysisId || analysisId !== end?.analysisId || !fromNodeIds.length || !toNodeIds.length) {
          segment.status = "unresolved";
          gaps.push({ kind: "local-value-endpoint", from: start?.id, to: end?.id, detail: "A precise parameter/call result and sink argument binding is required" });
        } else segment.request = { operation: "slice", mode: "dataflow", fromNodeIds, toNodeIds, maxPaths: Math.min(4, args.maxPaths || 4), maxHops: Math.min(100, args.maxHops || 30), budgetMs: bounded(args.budgetMs, 5e3, 100, 3e4) };
        if (!segments.some((s) => s.id === segment.id)) segments.push(segment);
      };
      for (let i = 0; i < path2.nodes.length; i++) {
        const node = path2.nodes[i], edge = path2.edges[i];
        if (!source && node.analysisId && (node.kind === "method" || node.kind === "call" || node.kind === "port" && ["http-ingress", "kafka-consume", "db-read"].includes(node.portType))) source = node;
        if (node.kind === "port" && ["http-egress", "kafka-produce", "db-write"].includes(node.portType) && source) {
          append(source, node);
          source = null;
        }
        if (edge?.kind === "exact-library-call") {
          const target = graph.nodes.get(edge.to);
          append(source, node, (edge.arguments || []).filter((a) => a.index > 0).map((a) => String(a.id)));
          const mappings = (edge.arguments || []).filter((a) => a.index > 0).flatMap((argument) => (target.parameters || []).filter((p) => p.index === argument.index).map((parameter) => ({ from: `argument:${argument.index}`, to: `parameter:${parameter.name}`, evidence: "exact signature argument position" })));
          boundaries.push({ edge: edge.id, kind: edge.kind, status: mappings.length ? "signature-binding" : "unresolved", evidence: edge.evidence, mappings });
          if (!mappings.length) gaps.push({ kind: "library-argument-binding", edge: edge.id, detail: "Exact method identity does not establish a value mapping without matching argument/parameter positions" });
          source = target;
        }
        if (edge && ["kafka-transport", "http-transport", "db-read", "db-write"].includes(edge.kind)) {
          const from = graph.nodes.get(edge.from), to = graph.nodes.get(edge.to), producer = from?.mappings || [], consumer = to?.mappings || [];
          let mappings = [], compatible = true;
          if (edge.kind.endsWith("-transport")) {
            mappings = producer.flatMap((p) => consumer.filter((c) => p.to === c.from && typeof p.to === "string").map((c) => ({ from: p.from, transport: p.to, to: c.to, evidence: { producer: p.evidence || from.evidence, consumer: c.evidence || to.evidence }, status: "declared" })));
            if (edge.kind === "kafka-transport" && edge.schemaCompatible !== true) {
              compatible = false;
              gaps.push({ kind: "transport-schema", edge: edge.id, detail: "Matching Kafka payload schema and version are required for composed value lineage" });
            }
          } else mappings = (edge.kind === "db-write" ? producer : consumer).filter((m) => typeof m.from === "string" && typeof m.to === "string").map((m) => ({ ...m, status: "declared" }));
          if (!mappings.length) {
            compatible = false;
            gaps.push({ kind: "boundary-field-mapping", edge: edge.id, detail: "Explicit compatible field mappings are required; transport/table identity alone is insufficient" });
          }
          const alternatives = edge.kind.endsWith("-transport") ? (graph.reverse.get(edge.to) || []).filter((other) => other.kind === edge.kind && other.from !== edge.from).map((other) => ({ port: other.from, evidence: other.evidence })) : [];
          if (alternatives.length && !graph.ambiguities.some((a) => a.boundary === edge.to)) graph.ambiguities.push({ boundary: edge.to, candidates: [edge.from, ...alternatives.map((a) => a.port)], reason: "The transport has other possible producers; this path does not establish a unique origin" });
          if (edge.kind === "db-read") {
            const write = boundaries.slice().reverse().find((b) => b.kind === "db-write");
            if (write && !write.mappings.some((w) => mappings.some((r) => w.to === r.from))) {
              compatible = false;
              gaps.push({ kind: "table-field-continuity", edge: edge.id, detail: "The written and read table fields do not have an explicit matching mapping" });
            }
          }
          boundaries.push({ edge: edge.id, kind: edge.kind, mappings, status: compatible ? "declared" : "unresolved", evidence: edge.evidence, controlTrigger: edge.controlTrigger, ...alternatives.length ? { alternatives, originUniqueness: "unknown" } : {} });
          if (edge.kind.endsWith("-transport") || edge.kind === "db-read") source = to;
        }
        if (i === path2.nodes.length - 1 && source && node.analysisId) append(source, node);
      }
      if (!segments.length) gaps.push({ kind: "missing-local-dataflow", detail: "No supported local value segment was identified" });
      return { ...path2, kind: "composed-data-lineage", segments, boundaries, gaps, proof: { status: "candidate", feasibility: "unknown", runtime: "unknown", fieldMappings: "declared", fieldSensitivity: "parameter/call-argument CPG paths joined through reviewed field declarations", controlTrigger: path2.kind === "data-dependency" ? false : void 0 } };
    }
    function comparisonProjection(a, db) {
      const entries = /* @__PURE__ */ new Map(), methods = /* @__PURE__ */ new Map();
      let bytes = 0, count = 0, truncated = false;
      const method = (id) => {
        if (!methods.has(String(id))) {
          const row = parse(db.prepare("select raw from records where type='symbol' and id=?").get(String(id)));
          methods.set(String(id), row?.fullName || null);
        }
        return methods.get(String(id));
      };
      const add = (key, value) => {
        if (!entries.has(key)) entries.set(key, []);
        entries.get(key).push(value);
      };
      for (const row of db.prepare("select raw from records order by type,file,line,id").iterate()) {
        bytes += Buffer.byteLength(row.raw);
        if (++count > 2e4 || bytes > 16 * 1048576) {
          truncated = true;
          break;
        }
        const r = JSON.parse(row.raw), source = origin(a, r.file), location = { repo: source.repo, sha: source.sha, file: source.file, line: r.line };
        const owner = method(r.method || r.caller), category = r.type;
        let key, value;
        if (category === "symbol") {
          key = [source.repo, r.fullName];
          value = { ...location, name: r.name, signature: r.fullName, methodSignature: r.signature, parameters: (r.parameters || []).map(({ id, ...p }) => p), returnType: r.returnType };
        } else if (category === "call") {
          key = [source.repo, owner, source.file, r.line, r.column, r.name];
          value = { ...location, owner, name: r.name, signature: r.methodFullName, code: r.code, dispatch: r.dispatch, arguments: (r.arguments || []).map(({ id, ...p }) => p) };
        } else if (category === "guard") {
          key = [source.repo, owner, source.file, r.line, r.kind];
          value = { ...location, owner, expression: r.expression, kind: r.kind, status: r.status === "declared" ? "declared" : "unknown" };
        } else if (category === "port") {
          key = [source.repo, owner, source.file, r.line, r.portType];
          value = { ...location, owner, type: r.portType, code: r.code, certainty: "candidate" };
        } else continue;
        add(category + ":" + JSON.stringify(key), { category, value });
      }
      for (const p of (a.ports || []).slice(0, 1e4)) {
        const handler = p.handler || {}, value = { name: p.id, service: p.service, env: p.env, type: p.type || p.portType, repo: p.repo, handler: { repo: handler.repo, file: handler.file, line: handler.line, signature: handler.signature, call: handler.call }, boundary: p.boundary, mappings: p.mappings, evidenceOrigin: p.evidence?.origin, disabled: p.disabled || p.enabled === false };
        add("effective-port:" + JSON.stringify([p.service, p.env, p.id]), { category: "effective-port", value });
      }
      for (const values of entries.values()) values.sort((x, y) => JSON.stringify(x.value).localeCompare(JSON.stringify(y.value)));
      return { entries, truncated };
    }
    function compare(analyses, databases, base) {
      const projections = analyses.map((a, i) => comparisonProjection(a, databases[i])), [left, right] = projections.map((p) => p.entries);
      for (const key of /* @__PURE__ */ new Set([...left.keys(), ...right.keys()])) {
        const before = left.get(key), after = right.get(key), comparable = (values) => values?.map(({ value }) => {
          const { sha, ...rest } = value;
          return rest;
        });
        if (JSON.stringify(comparable(before)) === JSON.stringify(comparable(after))) continue;
        base.results.push({ change: !before ? "added" : !after ? "removed" : "changed", category: (after || before)[0].category, ...before ? { before: before.length === 1 ? before[0].value : before.map((v) => v.value) } : {}, ...after ? { after: after.length === 1 ? after[0].value : after.map((v) => v.value) } : {} });
      }
      base.truncated ||= projections.some((p) => p.truncated);
      if (projections.some((p) => p.truncated)) base.gaps.push({ kind: "comparison-budget", detail: "Comparison covers at most 20000 projection records / 16 MiB per analysis; records outside that region were not compared" });
      base.proof = { kind: "projection-comparison", status: "structural", feasibility: "not-applicable", scope: "signatures, call sites, guards and effective typed ports; source bodies and runtime behavior are not compared" };
    }
    async function query(args, analyses, options = {}) {
      const databases = [];
      try {
        for (const a of analyses) databases.push(await index(a));
        if (args.operation === "inputs") return require_semantic_inputs().generate(analyses[0], databases[0], origin, args);
        if (args.operation === "snapshot") return require_semantic_snapshot().snapshot(analyses, databases, origin, args);
        const graph = createGraph(analyses, databases, { ...options, budgetMs: args.budgetMs, receiver: args.from?.receiver }), operation = args.operation || "symbols", mode = args.mode || "reachability", limit = bounded(args.limit, 30, 1, 200), maxHops = bounded(args.maxHops, 8, 1, 100), maxPaths = bounded(args.maxPaths, 8, 1, 20), deadline = Date.now() + bounded(args.budgetMs, 5e3, 100, 3e4);
        const coverage = databases.map((db, i) => ({ analysisId: analyses[i].id, ...JSON.parse(db.prepare("select value from metadata where key=?").get("coverage").value) }));
        const base = { protocol: "dt.semantic/v1", operation, mode, analyses: analyses.map(({ id, repo, sha, sourceDigest, revisionKey, language, workspace }) => ({ id, repo, sha, sourceDigest, revisionKey, language, workspace })), results: [], truncated: coverage.some((c) => c.summary.truncated), gaps: graph.gaps, ambiguity: graph.ambiguities, coverage, proof: { kind: mode === "reachability" ? "call-reachability" : mode, status: "static-candidate", feasibility: "unknown" }, dependencies: graph.bindings };
        const choose = (s) => {
          if (s?.argument !== void 0 && !s.kind) s = { ...s, kind: "call" };
          let out = graph.select(s || {});
          if (mode === "dataflow" && out.length > 1 && out.length <= 200 && out.every((n) => n.kind === "method")) {
            const concrete = out.filter((n) => !n.abstract);
            if (concrete.length === 1) {
              const m = concrete[0], a = graph.byAnalysis.get(m.analysisId);
              const chain = require_semantic_path_context().hierarchy(a, m.owner);
              if (!chain.incomplete && out.every((n) => n.analysisId === m.analysisId && (n.methodSignature === m.methodSignature || m.bridgeSignatures?.includes(n.methodSignature)) && n.name === m.name && chain.levels.some((l) => l.type && l.name === n.owner))) out = concrete;
            }
          }
          if (out.length > 1) graph.ambiguities.push({ selector: s, candidates: out.slice(0, 200).map((n) => n.id), truncated: out.length > 200 });
          return out.slice(0, 200);
        };
        base.overlayId = digest([analyses.map((a) => [a.id, a.overlayRevision || null, a.ports || [], a.bindings || []]), options.ports || [], options.bindings || []]);
        const queryKey = digest([analyses.map((a) => a.id), base.overlayId, args.operation, args.query, args.kind, args.from, args.to, args.target, args.mode]), offset = args.cursor ? parseCursor(args.cursor, queryKey) : 0;
        let paged = false;
        if (operation === "symbols" || operation === "search") {
          const q = String(args.query || "").slice(0, 300).toLowerCase(), pattern = "%" + q.replace(/[\\%_]/g, "\\$&") + "%";
          let skip = offset, total = 0;
          for (const a of graph.byAnalysis.values()) {
            const filter = "type='" + (args.kind === "call" ? "call" : "symbol") + "' and (lower(name) like ? escape '\\' or lower(full_name) like ? escape '\\')";
            const count = Number(a.db.prepare("select count(*) as n from records where " + filter).get(pattern, pattern).n);
            total += count;
            if (skip >= count) {
              skip -= count;
              continue;
            }
            const room = limit - base.results.length;
            if (room > 0) for (const r of rows(a.db, `select raw from records where ${filter} order by file,line,id limit ? offset ?`, [pattern, pattern, room, skip])) base.results.push(args.kind === "call" ? graph.callNode(a, r) : graph.symbol(a, r));
            skip = 0;
          }
          paged = true;
          base.total = total;
          base.nextCursor = offset + limit < total ? Buffer.from(JSON.stringify({ key: queryKey, offset: offset + limit })).toString("base64url") : null;
          if (!total && q) base.suggestion = { tool: "code_search", arguments: { pattern: args.query, ...analyses.length === 1 ? { repo: analyses[0].revisionKey } : { repos: [...new Set(analyses.map((a) => a.revisionKey))].join(",") } }, reason: "Symbol search matches method names/signatures, not parameter/local-variable names or source expressions; search source text or use a method selector with parameter" };
        } else if (operation === "flowmap") require_semantic_flow_plan().plan(graph, args, base);
        else if (operation === "ports") base.results = graph.ports.filter((p) => !args.kind || p.portType === args.kind);
        else if (operation === "compare") {
          if (analyses.length !== 2) throw Error("compare requires exactly two immutable analyses");
          compare(analyses, databases, base);
        } else if (operation === "assertions") {
          const selected = choose(args.target || args.from);
          for (const n of selected.filter((n2) => n2.kind === "method")) {
            const a = graph.byAnalysis.get(n.analysisId);
            for (const r of rows(a.db, "select raw from records where type='guard' and method=? limit ?", [n.locator.nodeId, limit + 1])) base.results.push({ ...r, id: identity(a, "guard:" + r.id), analysisId: a.id, repo: a.repo, sha: a.sha, status: r.status === "declared" ? "declared" : "unknown", method: n.id, reason: "Presence of a guard or validation call does not establish dominance, feasibility, or every-path enforcement" });
          }
          base.proof = { kind: "guard-evidence", status: "unknown", feasibility: "unknown" };
        } else if (["callers", "callees", "neighborhood", "neighbors"].includes(operation)) {
          const selected = choose(args.target || args.from);
          for (const node of selected) {
            graph.loadCalls(node);
            const outgoing = graph.adjacency.get(node.id) || [], incoming = operation === "callees" ? [] : graph.incoming(node);
            for (const edge of operation === "callers" ? incoming : operation === "callees" ? outgoing : [...incoming, ...outgoing]) base.results.push({ edge, node: graph.nodes.get(edge.from === node.id ? edge.to : edge.from) });
          }
        } else if (["paths", "slice"].includes(operation)) {
          const fromLine = args.from?.kind === "line", toLine = (args.to || args.target)?.kind === "line";
          const from = fromLine ? [] : choose(args.from), to = toLine ? [] : choose(args.to || args.target), targets = new Set(to.map((n) => n.id));
          if (from.length <= 1 && to.length <= 1) {
            const endpoints = {};
            for (const [side, node] of [["from", from[0]], ["to", to[0]]]) {
              if (!node) continue;
              const matches = graph.ports.filter((p) => /^(kafka|http)-/.test(p.portType) && p.analysisId === node.analysisId && (p.id === node.id || node.kind === "call" && p.callId === node.locator.nodeId || side === "from" && node.kind === "method" && ["http-ingress", "kafka-consume"].includes(p.portType) && p.handlerCandidates.includes(node.id)));
              if (matches.length) endpoints[side] = matches.slice(0, 16).map(({ portType, boundary, handlerName, repo, sha, revisionKey, workspace, library, service, file, line, certainty }) => ({ portType, boundary, handlerName, repo, sha, revisionKey, workspace, library, service, file, line, certainty }));
              if (matches.length > 16) base.gaps.push({ kind: "transport-endpoint-budget", side, omitted: matches.length - 16 });
            }
            if (endpoints.from || endpoints.to) base.transportEndpoints = endpoints;
          }
          const repositoryPort = (p) => p.evidence?.runtime === "unverified" && p.evidence?.owner && p.callId;
          const effects = graph.ports.filter((p) => repositoryPort(p) && to.some((n) => n.id === p.id || n.kind === "call" && n.analysisId === p.analysisId && n.locator.nodeId === p.callId));
          if (effects.length > 16) base.gaps.push({ kind: "repository-effect-budget", omitted: effects.length - 16 });
          if (effects.length) base.repositoryEffects = effects.slice(0, 16).map(({ analysisId, callId, portType, boundary, evidence }) => ({ analysisId, callId, portType, boundary, evidence, certainty: "candidate" }));
          const selectedValue = (node, selector = {}) => ({ kind: node.kind, name: node.name, repo: node.repo, signature: node.signature, file: node.file, line: node.line, ...node.code ? { call: node.code } : {}, ...selector.argument !== void 0 ? { argument: selector.argument, value: node.arguments?.find((p) => p.index === selector.argument)?.code ?? null } : {}, ...selector.parameter !== void 0 ? { parameter: selector.parameter } : {} });
          if (args.includeContext) base.pathContext = require_semantic_path_context().collect(graph, args, from, to);
          base.selectedValues = { from: from.slice(0, 8).map((n) => selectedValue(n, args.from)), to: to.slice(0, 8).map((n) => selectedValue(n, args.to || args.target)), omitted: Math.max(0, from.length - 8) + Math.max(0, to.length - 8), meaning: "Source expressions at selected values; these are not observed runtime amounts" };
          if (!fromLine && !from.length || !toLine && !to.length) base.gaps.push({ kind: "endpoint-not-found", detail: "No exact " + (!fromLine && !from.length ? "source" : "target") + " matched in this retained analysis; inspect semantic_search with the same analysis" });
          if (mode !== "reachability") {
            base.deepRequests = [];
            const ambiguous = from.length > 1 || to.length > 1;
            if (ambiguous) base.gaps.push({ kind: "endpoint-ambiguous", detail: "Several symbols match. Use repo, signature or file and line from selectedValues to select one endpoint." });
            let shared = false;
            for (const a of graph.byAnalysis.values()) {
              const starts = from.filter((n) => n.analysisId === a.id), ends = to.filter((n) => n.analysisId === a.id);
              if (!fromLine && !starts.length || !toLine && !ends.length) continue;
              if (ambiguous) continue;
              const nodeIds = (ns, source) => ns.flatMap((n) => {
                const selector = source ? args.from : args.to || args.target, parameter = selector?.parameter, argument = selector?.argument;
                if (n.kind === "method") return mode === "controlflow" ? source ? [n.locator.nodeId] : n.returnId ? [String(n.returnId)] : [] : source || parameter !== void 0 ? n.parameters.filter((p) => p.index > 0 && (parameter === void 0 || p.name === parameter || p.index === parameter)).map((p) => String(p.id)) : n.returnId ? [String(n.returnId)] : [];
                if (n.kind === "call") return mode === "controlflow" || source && argument === void 0 ? [n.locator.nodeId] : n.arguments.filter((p) => p.index > 0 && (argument === void 0 || p.index === argument)).map((p) => String(p.id));
                if (n.kind === "port") {
                  if (n.callId) {
                    const record = parse(a.db.prepare("select raw from records where type='call' and id=?").get(String(n.callId)));
                    return record ? mode === "controlflow" || source ? [String(record.id)] : (record.arguments || []).filter((p) => p.index > 0 && (argument === void 0 || p.index === argument)).map((p) => String(p.id)) : [];
                  }
                  if (["http-ingress", "kafka-consume", "scheduled"].includes(n.portType)) {
                    return n.handlerCandidates.flatMap((id) => {
                      const m = graph.nodes.get(id);
                      return mode === "controlflow" ? [m.locator.nodeId] : source ? m.parameters.filter((p) => p.index > 0 && (parameter === void 0 || p.name === parameter || p.index === parameter)).map((p) => String(p.id)) : [];
                    });
                  }
                }
                return [];
              });
              const location = (selector) => {
                if (selector?.kind !== "line") return null;
                const relative = require_semantic_protocol().relative(selector.file);
                if (!Number.isInteger(selector.line) || selector.line < 1) throw Error("A line endpoint requires a positive line and relative file");
                if (selector.analysisId && selector.analysisId !== a.id) return null;
                let matches = sources(a).filter((s) => (!selector.repo || s.repo === selector.repo) && (!selector.sha || s.sha === selector.sha));
                if (matches.length > 1) {
                  const present = a.db.prepare("select 1 from records where type='symbol' and file=? limit 1");
                  matches = matches.filter((s) => present.get(s.prefix ? s.prefix + "/" + relative : relative));
                }
                if (matches.length !== 1) {
                  base.gaps.push({ kind: "line-source-ambiguous", detail: "Select an exact repo for a line endpoint in a composite CPG" });
                  return null;
                }
                return { file: matches[0].prefix ? matches[0].prefix + "/" + relative : relative, line: selector.line, ...Object.fromEntries(["column", "code", "nodeLabel", "nodeId"].filter((k) => selector[k] !== void 0).map((k) => [k, selector[k]])) };
              };
              const fromLocation = location(args.from), toLocation = location(args.to || args.target);
              if (fromLine && !fromLocation || toLine && !toLocation) continue;
              shared = true;
              const fromNodeIds = nodeIds(starts, true), toNodeIds = nodeIds(ends, false);
              if ((fromLine ? fromLocation : fromNodeIds.length) && (toLine ? toLocation : toNodeIds.length)) base.deepRequests.push({ analysisId: a.id, request: { operation, mode, fromNodeIds, toNodeIds, ...base.pathContext?.receiverConstraints ? { receiverConstraints: { receiver: base.pathContext.receiverConstraints.receiver, excludedMethodIds: base.pathContext.receiverConstraints.excludedMethodIds, unsafe: base.pathContext.receiverConstraints.unsafe } } : {}, ...fromLocation ? { fromLocation } : {}, ...toLocation ? { toLocation } : {}, maxPaths, maxHops, budgetMs: bounded(args.budgetMs, 5e3, 100, 3e4) } });
              else {
                const source = !fromLine && !fromNodeIds.length, n = source ? starts[0] : ends[0];
                const values = (n.parameters || n.arguments || []).filter((p) => p.index > 0).map((p) => p.name || p.index);
                base.gaps.push({ kind: "endpoint-value-unavailable", analysisId: a.id, detail: (source ? "Source " : "Target ") + n.name + " has no matching value. " + (values.length ? "Available " + (n.parameters ? "parameters" : "arguments") + " (one-based): " + values.join(", ") : "Select a concrete expression or use reachability for a call without values.") });
              }
            }
            if (!shared && !ambiguous && !fromLine && !toLine && from.length && to.length) base.gaps.push({ kind: "dataflow-boundary", detail: "Endpoints belong to separate graphs. Reindex the pinned service and its libraries with composite:true. Transport reachability alone cannot prove value flow." });
            base.proof = { kind: mode, status: "requires-deep-query", feasibility: "unknown" };
          }
          {
            const queue = from.map((n) => ({ node: n, path: [n.id], edges: [] }));
            let visited = 0;
            while (queue.length && base.results.length < maxPaths && visited++ < 2e4 && Date.now() < deadline) {
              const item = queue.shift();
              if (targets.has(item.node.id)) {
                const data = item.edges.some((e) => e.nature === "data-dependency");
                base.results.push({ id: "path:" + digest(item.path).slice(0, 24), kind: data ? "data-dependency" : "call-reachability", nodes: item.path.map((id) => graph.nodes.get(id)), edges: item.edges, conditions: [], proof: { status: "static-candidate", feasibility: "unknown", controlTrigger: data ? false : void 0, distributed: item.edges.some((e) => e.kind.endsWith("-transport")), note: "Call and boundary reachability does not establish value flow, path feasibility, or universal assertions" } });
                continue;
              }
              if (item.path.length >= maxHops) continue;
              graph.loadCalls(item.node);
              for (const edge of graph.adjacency.get(item.node.id) || []) {
                if (item.path.includes(edge.to)) continue;
                const next = graph.nodes.get(edge.to);
                if (next) queue.push({ node: next, path: [...item.path, edge.to], edges: [...item.edges, edge] });
                if (queue.length > 2e4) {
                  base.truncated = true;
                  queue.length = 2e4;
                  break;
                }
              }
            }
            if (queue.length) base.truncated = true;
          }
          for (const candidate of base.results) {
            const conditions = [];
            for (const node of candidate.nodes.filter((n) => n.kind === "method")) {
              const a = graph.byAnalysis.get(node.analysisId);
              for (const guard of rows(a.db, "select raw from records where type='guard' and method=? limit 100", [node.locator.nodeId])) conditions.push({ ...guard, analysisId: a.id, repo: node.repo, sha: node.sha, status: guard.status === "declared" ? "declared" : "unknown", scope: "method evidence; applicability to this call path is unproven" });
            }
            candidate.conditions = conditions;
          }
          if (mode === "dataflow" && base.results.some((path2) => path2.edges.some((edge) => ["kafka-transport", "http-transport", "db-read", "db-write", "exact-library-call"].includes(edge.kind)))) {
            base.compositions = base.results.map((path2) => planComposition(graph, path2, args));
            base.results = [];
            base.gaps = base.gaps.filter((g) => g.kind !== "dataflow-boundary");
          } else if (mode !== "reachability") base.results = [];
        } else throw Error("Unsupported semantic operation");
        if (!paged) {
          const all = base.results;
          base.results = all.slice(offset, offset + limit);
          base.total = all.length;
          base.nextCursor = offset + limit < all.length ? Buffer.from(JSON.stringify({ key: queryKey, offset: offset + limit })).toString("base64url") : null;
        }
        base.truncated ||= graph.truncated();
        base.gaps = base.gaps.slice(0, 200);
        base.ambiguity = base.ambiguity.slice(0, 100);
        base.counts = { nodes: graph.nodes.size, edges: [...graph.adjacency.values()].reduce((n, e) => n + e.length, 0) };
        return base;
      } finally {
        for (const db of databases) db.close();
      }
    }
    function parseCursor(cursor, key) {
      let c;
      try {
        c = JSON.parse(Buffer.from(cursor, "base64url"));
      } catch {
        throw Error("Invalid semantic cursor");
      }
      if (c.key !== key || !Number.isInteger(c.offset) || c.offset < 0) throw Error("Cursor belongs to another immutable query");
      return c.offset;
    }
    module2.exports = { query, index, INDEX_VERSION };
  }
});

// lib/semantic-query-worker.js
var { parentPort, workerData } = require("worker_threads");
require_semantic_query_engine().query(workerData.args, workerData.analyses, workerData.options).then((value) => parentPort.postMessage({ ok: true, value }), (error) => parentPort.postMessage({ ok: false, error: { message: error.message, code: error.code } }));
