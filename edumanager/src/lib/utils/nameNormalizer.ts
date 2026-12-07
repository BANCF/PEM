export type NameNormalizationMatchType =
  | "already_ok"
  | "exact"
  | "exact_with_tag"
  | "partial_anchored"
  | "case_only"
  | "nfc_only"
  | "unchanged"
  | "no_match";

export interface NormalizeNameOptions {
  fixAllCaps?: boolean;
}

export interface NameNormalizationResult {
  original: string;
  normalized: string;
  changed: boolean;
  reason: NameNormalizationMatchType;
  extraTag?: string;
}

export function toAsciiNameSlug(str: string): string {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/g, "d")
    .replace(/Đ/g, "D")
    .toLowerCase()
    .replace(/[^a-z]/g, "");
}

export function isAllUppercaseName(tokens: string[]): boolean {
  if (tokens.length < 2) return false;
  let hasLetterToken = false;

  for (const token of tokens) {
    if (!/\p{L}/u.test(token)) continue;
    hasLetterToken = true;
    const upper = token.toLocaleUpperCase("vi-VN");
    const lower = token.toLocaleLowerCase("vi-VN");
    if (token !== upper || token === lower) {
      return false;
    }
  }

  return hasLetterToken;
}

export function toVietnameseTitleCase(token: string): string {
  const chars = Array.from(String(token || ""));
  if (chars.length === 0) return "";
  const [first, ...rest] = chars;
  return (
    first.toLocaleUpperCase("vi-VN") +
    rest.join("").toLocaleLowerCase("vi-VN")
  );
}

function getLocalVariants(email: string): string[] {
  const rawLocal = String(email || "").trim().toLowerCase().split("@")[0] || "";
  const alnum = rawLocal.replace(/[^a-z0-9]/g, "");
  const alphaOnly = alnum.replace(/[0-9]/g, "");

  const variants: string[] = [];
  const add = (value: string) => {
    if (value && !variants.includes(value)) {
      variants.push(value);
    }
  };

  if (alphaOnly) add(alphaOnly);
  if (/^gv[a-z]{5,}$/.test(alphaOnly)) {
    add(alphaOnly.slice(2));
  }

  const noTrailNum = alnum.replace(/[0-9]+$/, "");
  if (noTrailNum && /^[a-z]+$/.test(noTrailNum)) {
    add(noTrailNum);
  }

  const noTrailCode = alnum.replace(/[a-z][0-9]+$/, "");
  if (noTrailCode && /^[a-z]{5,}$/.test(noTrailCode)) {
    add(noTrailCode);
  }

  return variants;
}

function findContiguousOrder(toks: string[], target: string): string[] | null {
  const n = toks.length;
  if (n < 2 || !target) return null;

  const slugs = toks.map(toAsciiNameSlug);
  if (slugs.some((s) => !s)) return null;

  const totalLen = slugs.reduce((sum, s) => sum + s.length, 0);
  if (totalLen !== target.length) return null;

  // Check original order first (k = 0), then cyclic rotations (k = 1..n-1)
  for (let k = 0; k < n; k++) {
    const rotatedSlugs = [...slugs.slice(k), ...slugs.slice(0, k)].join("");
    if (rotatedSlugs === target) {
      return [...toks.slice(k), ...toks.slice(0, k)];
    }
  }

  // Fallback permutation backtracking for non-cyclic token reorderings
  if (n <= 7) {
    const used = new Array<boolean>(n).fill(false);
    const path: string[] = [];

    const dfs = (pos: number): boolean => {
      if (pos === target.length) {
        return path.length === n;
      }
      for (let i = 0; i < n; i++) {
        if (used[i]) continue;
        const slug = slugs[i];
        if (target.startsWith(slug, pos)) {
          used[i] = true;
          path.push(toks[i]);
          if (dfs(pos + slug.length)) return true;
          path.pop();
          used[i] = false;
        }
      }
      return false;
    };

    if (dfs(0)) return path;
  }

  return null;
}

function matchesAnchoredOrder(
  slugs: string[],
  orderIndices: number[],
  target: string
): boolean {
  const n = orderIndices.length;
  if (n < 2) return false;

  const firstSlug = slugs[orderIndices[0]];
  if (!target.startsWith(firstSlug, 0)) return false;

  let minPos = firstSlug.length;
  for (let d = 1; d < n - 1; d++) {
    const midSlug = slugs[orderIndices[d]];
    const idx = target.indexOf(midSlug, minPos);
    if (idx === -1) return false;
    minPos = idx + midSlug.length;
  }

  const lastSlug = slugs[orderIndices[n - 1]];
  const endPos = target.length - lastSlug.length;
  return endPos >= minPos && target.endsWith(lastSlug);
}

function findPartialAnchoredOrder(toks: string[], target: string): string[] | null {
  const n = toks.length;
  if (n < 2 || n > 5 || !target) return null;

  const slugs = toks.map(toAsciiNameSlug);
  if (slugs.some((s) => s.length < 2)) return null;

  // Keep existing order when it already anchors cleanly at start and end
  const identityOrder = Array.from({ length: n }, (_, i) => i);
  if (matchesAnchoredOrder(slugs, identityOrder, target)) {
    return [...toks];
  }

  const used = new Array<boolean>(n).fill(false);
  const path: string[] = [];

  const dfsSub = (minPos: number, depth: number): boolean => {
    if (depth === n) return true;

    for (let i = 0; i < n; i++) {
      if (used[i]) continue;
      const slug = slugs[i];

      if (depth === 0) {
        if (!target.startsWith(slug, 0)) continue;
        used[i] = true;
        path.push(toks[i]);
        if (dfsSub(slug.length, 1)) return true;
        path.pop();
        used[i] = false;
      } else if (depth === n - 1) {
        const endPos = target.length - slug.length;
        if (endPos < minPos || !target.endsWith(slug)) continue;
        used[i] = true;
        path.push(toks[i]);
        if (dfsSub(target.length, n)) return true;
        path.pop();
        used[i] = false;
      } else {
        let idx = target.indexOf(slug, minPos);
        while (idx !== -1) {
          used[i] = true;
          path.push(toks[i]);
          if (dfsSub(idx + slug.length, depth + 1)) return true;
          path.pop();
          used[i] = false;
          idx = target.indexOf(slug, idx + 1);
        }
      }
    }

    return false;
  };

  if (dfsSub(0, 0)) return path;
  return null;
}

export function normalizeFullNameByEmail(
  fullName: string,
  email: string,
  options?: NormalizeNameOptions
): NameNormalizationResult {
  const original = String(fullName || "");
  const nfc = original.normalize("NFC").replace(/\s+/g, " ").trim();
  const fixAllCaps = options?.fixAllCaps !== false;

  if (!nfc || !email || !email.includes("@")) {
    return {
      original,
      normalized: original,
      changed: false,
      reason: "unchanged",
    };
  }

  const tokens = nfc.split(" ");
  if (tokens.length < 2) {
    return {
      original,
      normalized: original,
      changed: false,
      reason: "unchanged",
    };
  }

  const localVariants = getLocalVariants(email);

  const finalize = (
    orderedNameTokens: string[],
    extraTags: string[],
    matchType: "exact" | "exact_with_tag" | "partial_anchored",
    extraTag?: string
  ): NameNormalizationResult => {
    const finalNameTokens =
      fixAllCaps && isAllUppercaseName(orderedNameTokens)
        ? orderedNameTokens.map(toVietnameseTitleCase)
        : orderedNameTokens;

    const normalized = [...finalNameTokens, ...extraTags].join(" ");
    const changed = normalized !== original;

    if (!changed) {
      return {
        original,
        normalized,
        changed: false,
        reason: "already_ok",
        ...(extraTag ? { extraTag } : {}),
      };
    }

    if (normalized === nfc) {
      return {
        original,
        normalized,
        changed: true,
        reason: "nfc_only",
        ...(extraTag ? { extraTag } : {}),
      };
    }

    if (
      extraTags.length === 0 &&
      finalNameTokens.length === tokens.length &&
      finalNameTokens.every(
        (t, i) => t.toLocaleLowerCase("vi-VN") === tokens[i].toLocaleLowerCase("vi-VN")
      )
    ) {
      return {
        original,
        normalized,
        changed: true,
        reason: "case_only",
      };
    }

    return {
      original,
      normalized,
      changed: true,
      reason: matchType,
      ...(extraTag ? { extraTag } : {}),
    };
  };

  // Tier 1: Exact contiguous match of all tokens
  for (const target of localVariants) {
    const ordered = findContiguousOrder(tokens, target);
    if (ordered) {
      return finalize(ordered, [], "exact");
    }
  }

  // Tier 2: Drop 1 short extra non-name tag token (e.g., "TA")
  if (tokens.length >= 3) {
    for (let dropIdx = 0; dropIdx < tokens.length; dropIdx++) {
      const dropped = tokens[dropIdx];
      if (dropped.length > 6) continue;
      const subTokens = tokens.filter((_, i) => i !== dropIdx);
      for (const target of localVariants) {
        const ordered = findContiguousOrder(subTokens, target);
        if (ordered) {
          return finalize(ordered, [dropped], "exact_with_tag", dropped);
        }
      }
    }
  }

  // Tier 3: Partial name (missing middle names) anchored at start and end
  if (tokens.length >= 2 && tokens.length <= 5) {
    for (const target of localVariants) {
      const ordered = findPartialAnchoredOrder(tokens, target);
      if (ordered) {
        return finalize(ordered, [], "partial_anchored");
      }
    }
  }

  return {
    original,
    normalized: original,
    changed: false,
    reason: "no_match",
  };
}

export function formatDisplayFullNameByEmail(
  fullName: string,
  email: string,
  options?: NormalizeNameOptions
): string {
  return normalizeFullNameByEmail(fullName, email, options).normalized || fullName;
}
