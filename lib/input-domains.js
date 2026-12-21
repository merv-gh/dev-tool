// A finite domain supports random access without constructing its Cartesian
// product. BigInt ranks keep even very large nested products exact.
function scalar(values) {
  return { size: BigInt(values.length), at: i => values[Number(i)], pick: random => random(values.length) };
}

function product(parts, assemble) {
  const size = parts.reduce((n, p) => n * p.size, 1n);
  return {
    size,
    at(i) {
      return assemble(parts.map(p => {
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

// Combinatorial number system. Each set has exactly one sorted rank vector.
function subset(element, k) {
  const size = choose(element.size, k);
  return {
    size, pick: random => random(size),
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

// Sample alternatives (including lengths) evenly, so the largest list size
// doesn't drown out the empty and singleton cases.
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
    parts.push(set ? subset(element, k) : product(Array(k).fill(element), items => items));
  }
  return union(parts);
}

function sample(domain, limit, seed, offset) {
  // Mulberry32, concatenating words for ranks beyond Number.MAX_SAFE_INTEGER.
  function random(n) {
    n = BigInt(n);
    let r = 0n;
    for (let m = n; m; m >>= 32n) {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
      t ^= t + Math.imul(t ^ t >>> 7, 61 | t);
      r = (r << 32n) | BigInt((t ^ t >>> 14) >>> 0);
    }
    return r % n;
  }
  const start = BigInt(offset ?? 0);
  if (start >= domain.size) throw Error('offset must be smaller than combinations (' + domain.size + ')');
  const sampling = offset == null && domain.size > limit;
  const ranks = new Set([start]);
  if (sampling) {
    for (let i = 0; i < limit * 8 && ranks.size < limit; i++) ranks.add(domain.pick(random));
  }
  // Also guarantees termination when sampling near the size of the domain.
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
  return { strategy: sampling ? 'sample' : 'enumerate',
    ...(!sampling && {offset:start.toString(), nextOffset:next < domain.size ? next.toString() : null}),
    cases, generated: cases.length, combinations: domain.size.toString(),
    exhaustive: domain.size === BigInt(cases.length), byteLimitReached: cases.length < ranks.size };
}
module.exports = { scalar, product, collection, union, sample };
