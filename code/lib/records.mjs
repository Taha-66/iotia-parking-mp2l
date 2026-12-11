// Keep display names separate from the specification's database column names.
export function detectionRecord(row) {
  return { ...row, event_id: row.id, received_at: row.created_at, occurred_at: row.detected_at };
}
export function commandRecord(row) {
  const status = { sent: 'published', executed: 'acknowledged' }[row.status] || row.status;
  return { ...row, command: row.action, status, created_at: row.issued_at,
    requested_by: row.issued_by, acknowledged_at: row.acked_at };
}
