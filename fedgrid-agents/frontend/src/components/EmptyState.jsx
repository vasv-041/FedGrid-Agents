import React from 'react';
import { Link } from 'react-router-dom';
import { UploadCloud } from 'lucide-react';

export default function EmptyState({
  title = 'Upload a dataset to build your city',
  description = 'Import an hourly electricity CSV with site IDs, timestamps, kWh loads, and site types to spin up isolated partitions, federated learning, and the 3D city.',
  actionLabel = 'Go to Upload & Setup',
  actionTo = '/',
}) {
  return (
    <div className="glass-panel empty-state">
      <div className="empty-icon">
        <UploadCloud size={24} />
      </div>
      <h2 style={{ fontSize: 19, marginBottom: 8 }}>{title}</h2>
      <p style={{ fontSize: 14, color: 'var(--text-muted)', marginBottom: 20 }}>
        {description}
      </p>
      <Link to={actionTo} className="btn btn-primary">
        {actionLabel}
      </Link>
    </div>
  );
}
