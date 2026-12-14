import { useMemo, useState } from 'react';
import type { GraphNode } from '../types/graph';
import { publishedCommunityColor } from '../utils/publishedCommunities';

const paths = {
  '3d': 'M12 2 21 7v10l-9 5-9-5V7z M3 7l9 5 9-5M12 12v10',
  '2d': 'm3 5 6-2 6 3 6-2v15l-6 2-6-3-6 2zM9 3v15M15 6v15',
  dashboard: 'M4 20v-7m8 7V4m8 16V9',
  communities: 'M8 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm8 12a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM5 21a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM19 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM8 9l-3 8m5-9 4 8m3-1 2-6',
  catalog: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z',
  plus: 'M5 12h14M12 5v14', minus: 'M5 12h14',
  fit: 'M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5m5-3a4 4 0 1 0 8 0 4 4 0 1 0-8 0',
  text: 'M5 8V5h14v3m-7-3v14m-4 0h8',
  bookmark: 'M6 3h12v18l-6-4-6 4z',
  list: 'M8 6h12M8 12h12M8 18h12M3 6h.5M3 12h.5M3 18h.5',
  close: 'm6 6 12 12M18 6 6 18',
  compass: 'M22 12a10 10 0 1 0-20 0 10 10 0 1 0 20 0ZM8 16l2-6 6-2-2 6z',
};

export function Icon({ name, filled = false }: { name: keyof typeof paths; filled?: boolean }) {
  return <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round"><path d={paths[name]} /></svg>;
}

const key = 'clustr.saved-communities';
function readSaved(): Set<string> {
  try {
    const ids = JSON.parse(localStorage.getItem(key) ?? '[]');
    if (Array.isArray(ids)) return new Set(ids.filter(id => typeof id === 'string'));
  } catch { /* Private browsing can disable storage. */ }
  return new Set();
}

interface Props {
  nodes: GraphNode[];
  degrees: Map<string, number>;
  preview: (id: string | null) => void;
  select: (node: GraphNode) => void;
  highlighted?: string;
  compact: boolean;
}

export function CommunityDirectory({ nodes, degrees, preview, select, highlighted, compact }: Props) {
  const [expanded, setExpanded] = useState(!compact);
  const [saved, setSaved] = useState(readSaved);
  const [sort, setSort] = useState<'Size' | 'Routes' | 'Saved'>('Size');
  const ranked = useMemo(() => {
    const score = (node: GraphNode) => sort === 'Routes' ? degrees.get(node.id) ?? 0 : node.val ?? 0;
    return nodes.filter(n => n.type === 'community' && (sort !== 'Saved' || saved.has(n.id)))
      .sort((a,b) => score(b) - score(a) || a.id.localeCompare(b.id));
  }, [nodes, degrees, sort, saved]);

  function toggle(id: string) {
    const next = new Set(saved);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSaved(next);
    try { localStorage.setItem(key, JSON.stringify([...next])); } catch { /* Keep session state. */ }
  }

  if (!expanded) return <button className="atlas-open" onClick={() => setExpanded(true)}><Icon name="list" /> Communities</button>;
  return <aside className="atlas-directory" aria-label="Community directory" onMouseLeave={() => preview(null)}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) preview(null); }}
    onKeyDown={event => {
      if (event.key === 'Escape') { event.stopPropagation(); preview(null); setExpanded(false); }
    }}>
    <div className="atlas-heading"><h2>Communities</h2>
      <button aria-label="Collapse communities" onClick={() => { preview(null); setExpanded(false); }}><Icon name="close" /></button>
    </div>
    <div className="atlas-sort" role="group" aria-label="Order communities">
      {(['Size', 'Routes', 'Saved'] as const).map(option =>
        <button key={option} aria-pressed={sort === option} onClick={() => { preview(null); setSort(option); }}>{option}</button>)}
    </div>
    <div className="atlas-rows">
      {ranked.length === 0 && <p>Bookmark a community to find it here when it’s in view.</p>}
      {ranked.map(n => {
        const label = n.display_name || n.name || n.id;
        const pinned = saved.has(n.id);
        return <div key={n.id} className="atlas-row" data-active={highlighted === n.id}
          onMouseEnter={() => preview(n.id)} onMouseLeave={() => preview(null)} onFocus={() => preview(n.id)}>
          <button title={label} aria-label={`Explore ${label}`} onClick={() => { preview(null); select(n); }}>
            <i style={{color: n.primary_color || publishedCommunityColor(n.id)}} />
            <span>{label.split(' · ')[0]}</span>
            <small>{(sort === 'Routes' ? degrees.get(n.id) ?? 0 : n.val ?? 0).toLocaleString()}</small>
          </button>
          <button aria-label={`Save ${label}`} aria-pressed={pinned} onClick={() => { preview(null); toggle(n.id); }}><Icon name="bookmark" filled={pinned} /></button>
        </div>;
      })}
    </div>
    <footer>{sort === 'Routes' ? 'Routes in this view' : 'Entities per community'} · {ranked.length.toLocaleString()} shown</footer>
  </aside>;
}
