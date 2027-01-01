/** CSV for the /debug exports: every field quoted, quotes doubled, rows joined by newlines. */

export function escapeCsv(value: string): string {
    return `"${value.replace(/"/g, '""')}"`;
}

export function toCsv(header: string, rows: string[][]): string {
    return [header, ...rows.map(row => row.map(escapeCsv).join(','))].join('\n');
}
