export interface HierarchicalFolderNode {
  id: string;
  name: string;
  parentId?: string;
}

export interface FlattenedFolderOption<T extends HierarchicalFolderNode> {
  item: T;
  depth: number;
  pathLabel: string;
  indentedLabel: string;
}

/**
 * Cleans dangling or cyclic `parentId` links so the folder collection is always a valid forest.
 */
export function sanitizeParentLinks<T extends HierarchicalFolderNode>(items: T[]): T[] {
  const byId = new Map<string, T>();
  for (const item of items) {
    if (item && item.id) byId.set(item.id, item);
  }

  return items.map((item) => {
    const rawParent = typeof item.parentId === 'string' ? item.parentId.trim() : '';
    if (!rawParent || rawParent === item.id || !byId.has(rawParent)) {
      if (item.parentId === undefined) return item;
      const copy = { ...item };
      delete copy.parentId;
      return copy;
    }
    // Cycle detection walking upward
    const seen = new Set<string>([item.id]);
    let cur: string | undefined = rawParent;
    let cyclic = false;
    while (cur) {
      if (seen.has(cur)) {
        cyclic = true;
        break;
      }
      seen.add(cur);
      const nextParent: string | undefined = byId.get(cur)?.parentId;
      cur = typeof nextParent === 'string' && nextParent.trim() ? nextParent.trim() : undefined;
    }
    if (cyclic) {
      const copy = { ...item };
      delete copy.parentId;
      return copy;
    }
    if (item.parentId === rawParent) return item;
    return { ...item, parentId: rawParent };
  });
}

/**
 * Checks whether setting `candidateParentId` as parent of `itemId` would create a self-link or cycle.
 */
export function wouldCreateFolderCycle<T extends HierarchicalFolderNode>(
  items: T[],
  itemId: string,
  candidateParentId?: string | null
): boolean {
  const nextParent = typeof candidateParentId === 'string' ? candidateParentId.trim() : '';
  if (!nextParent) return false;
  if (nextParent === itemId) return true;
  const byId = new Map(items.map((x) => [x.id, x]));
  const seen = new Set<string>([itemId]);
  let cur: string | undefined = nextParent;
  while (cur) {
    if (seen.has(cur)) return true;
    seen.add(cur);
    const p: string | undefined = byId.get(cur)?.parentId;
    cur = typeof p === 'string' && p.trim() ? p.trim() : undefined;
  }
  return false;
}

/**
 * Returns direct child nodes for a given parentId (`null` / `undefined` returns root nodes).
 * Nodes whose parentId points to a non-existent folder are treated as root nodes so they are never lost.
 */
export function getDirectChildren<T extends HierarchicalFolderNode>(
  items: T[],
  parentId?: string | null
): T[] {
  const clean = sanitizeParentLinks(items);
  const validIds = new Set(clean.map((x) => x.id));
  const target = typeof parentId === 'string' && parentId.trim() ? parentId.trim() : null;
  if (target === null) {
    return clean.filter((x) => {
      const p = typeof x.parentId === 'string' ? x.parentId.trim() : '';
      return !p || !validIds.has(p) || p === x.id;
    });
  }
  return clean.filter((x) => {
    const p = typeof x.parentId === 'string' ? x.parentId.trim() : '';
    return p === target && x.id !== target;
  });
}

/**
 * Returns a Set containing `rootId` and all of its recursive descendant IDs (cycle-safe).
 */
export function getSubtreeIds<T extends HierarchicalFolderNode>(
  items: T[],
  rootId: string
): Set<string> {
  const childrenByParent = new Map<string, string[]>();
  for (const item of items) {
    const parent = typeof item.parentId === 'string' ? item.parentId.trim() : '';
    if (!parent || parent === item.id) continue;
    const list = childrenByParent.get(parent);
    if (list) list.push(item.id);
    else childrenByParent.set(parent, [item.id]);
  }
  const result = new Set<string>();
  const stack = [rootId];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (result.has(cur)) continue;
    result.add(cur);
    const kids = childrenByParent.get(cur);
    if (kids) {
      for (const kid of kids) {
        if (!result.has(kid)) stack.push(kid);
      }
    }
  }
  return result;
}

/**
 * Returns the ancestor chain from root down to `id` inclusive: `[root, ..., parent, current]`.
 */
export function getFolderBreadcrumbs<T extends HierarchicalFolderNode>(
  items: T[],
  id: string
): T[] {
  const byId = new Map(items.map((x) => [x.id, x]));
  const chain: T[] = [];
  const seen = new Set<string>();
  let cur = byId.get(id);
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.push(cur);
    const parent = typeof cur.parentId === 'string' ? cur.parentId.trim() : '';
    cur = parent ? byId.get(parent) : undefined;
  }
  chain.reverse();
  return chain;
}

/**
 * Returns a human-readable hierarchical path like `"Finiti / Bracket 3"` (or `""` if not found).
 */
export function getFolderPathLabel<T extends HierarchicalFolderNode>(
  items: T[],
  id?: string | null,
  separator = ' / '
): string {
  if (!id) return '';
  const chain = getFolderBreadcrumbs(items, id);
  return chain.map((n) => n.name).join(separator);
}

/**
 * Flattens the folder forest in pre-order traversal for `<select>` dropdowns,
 * optionally excluding a node and all of its descendants (e.g. when picking a parent folder).
 */
export function flattenFolderTreeOptions<T extends HierarchicalFolderNode>(
  items: T[],
  excludeSubtreeOfId?: string | null
): FlattenedFolderOption<T>[] {
  const clean = sanitizeParentLinks(items);
  const excluded = excludeSubtreeOfId ? getSubtreeIds(clean, excludeSubtreeOfId) : new Set<string>();
  const childrenByParent = new Map<string | null, T[]>();

  for (const item of clean) {
    if (excluded.has(item.id)) continue;
    const key = item.parentId && !excluded.has(item.parentId) ? item.parentId : null;
    const bucket = childrenByParent.get(key);
    if (bucket) bucket.push(item);
    else childrenByParent.set(key, [item]);
  }

  const out: FlattenedFolderOption<T>[] = [];
  const visited = new Set<string>();

  const walk = (parentKey: string | null, depth: number, prefix: string[]) => {
    const nodes = childrenByParent.get(parentKey) || [];
    for (const node of nodes) {
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      const nextPrefix = [...prefix, node.name];
      const pathLabel = nextPrefix.join(' / ');
      const indentedLabel =
        depth === 0 ? node.name : `${'— '.repeat(Math.min(depth, 4))}${node.name}`;
      out.push({ item: node, depth, pathLabel, indentedLabel });
      walk(node.id, depth + 1, nextPrefix);
    }
  };

  walk(null, 0, []);
  return out;
}

/**
 * Reparents direct children of `deletedId` to `deletedNode.parentId` (or root) when deleting a folder.
 */
export function removeFolderAndReparentChildren<T extends HierarchicalFolderNode>(
  items: T[],
  deletedId: string
): { remaining: T[]; fallbackParentId?: string } {
  const deleted = items.find((x) => x.id === deletedId);
  const fallbackParentId =
    deleted?.parentId && deleted.parentId !== deletedId && items.some((x) => x.id === deleted.parentId)
      ? deleted.parentId
      : undefined;

  const remaining = items
    .filter((x) => x.id !== deletedId)
    .map((x) => {
      if (x.parentId !== deletedId) return x;
      if (fallbackParentId) return { ...x, parentId: fallbackParentId };
      const copy = { ...x };
      delete copy.parentId;
      return copy;
    });

  return { remaining: sanitizeParentLinks(remaining), fallbackParentId };
}
