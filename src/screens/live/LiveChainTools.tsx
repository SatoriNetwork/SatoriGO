// The page of the chain's own tools: one row a tool (see chainTools.ts). A tool's
// screen opens in its place and Back returns to the list.

import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { chainDisplayName } from '../../store/liveStore';
import { LiveNav } from './LiveNav';
import { Header } from './pageParts';
import { activeChainTools } from './chainTools';

export function LiveChainTools({ open: first, onBack }: { open?: string; onBack(): void }) {
  const [openId, setOpenId] = useState<string | null>(first ?? null);
  const tools = activeChainTools();
  const open = tools.find((t) => t.id === openId);
  if (open) return <open.screen onBack={() => setOpenId(null)} />;
  return (
    <div className="app-frame screen-enter">
      <Header title={`${chainDisplayName()} tools`} onBack={onBack} pill />
      <div className="app-content" data-testid="live-chain-tools">
        <div className="stack">
          {tools.map((tool) => (
            <button
              key={tool.id}
              type="button"
              className="list-row"
              onClick={() => setOpenId(tool.id)}
              data-testid={`live-chain-tool-${tool.id}`}
            >
              <span className="row-icon">
                <tool.icon size={17} />
              </span>
              <span className="row-main">
                <span className="row-title">{tool.title}</span>
                <span className="row-desc">{tool.desc}</span>
              </span>
              <ChevronRight size={16} className="text-faint" />
            </button>
          ))}
        </div>
      </div>
      <LiveNav />
    </div>
  );
}
