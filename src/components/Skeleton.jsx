import React from 'react';

export function PanelSkeleton({ rows = 4 }) {
  return (
    <div className="glass-panel stack-md" aria-busy="true" aria-label="Loading content">
      <div className="skeleton" style={{ height: 22, width: '36%' }} />
      <div className="skeleton" style={{ height: 14, width: '58%' }} />
      <div className="stack-md" style={{ marginTop: 8 }}>
        {Array.from({ length: rows }).map((_, idx) => (
          <div
            key={idx}
            className="skeleton"
            style={{ height: 38, width: '100%' }}
          />
        ))}
      </div>
    </div>
  );
}
