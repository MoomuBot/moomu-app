// Setup and Settings must agree on the import path and its limits.
export const services = [
  {
    id: 'streamelements', name: 'StreamElements',
    how: 'Use a private token to review commands, timers and counters. You can also bring over rewards, chat stats and stream history. If you select points settings, they replace your current settings when you confirm.',
    adjust: [['Check timers', '/app/commands?tab=timers'], ['Check points and rewards', '/app/points']],
  },
  {
    id: 'streamlabs', name: 'Streamlabs',
    how: 'Bring command files and CSV exports of points, watch time or past tips. Match viewers to the right platform and recreate Cloudbot timers separately.',
    adjust: [['Set up timers', '/app/commands?tab=timers'], ['Check viewer balances', '/app/points?tab=viewers']],
  },
  {
    id: 'nightbot', name: 'Nightbot',
    how: 'Enter your channel name to review public commands. Recreate timers, filters and song requests separately.',
    adjust: [['Set up timers', '/app/commands?tab=timers'], ['Review filters', '/app/moderation'], ['Set up song requests', '/app/songs']],
  },
  {
    id: 'fossabot', name: 'Fossabot',
    how: 'Enter your channel name to review public commands. Set cooldowns in Moomu and recreate timers and counters separately.',
    adjust: [['Adjust commands', '/app/commands'], ['Set up timers', '/app/commands?tab=timers'], ['Set up counters', '/app/commands?tab=counters']],
  },
  {
    id: 'other', name: 'CSV or JSON file',
    how: 'Use the CSV template or a JSON command list from another bot. CSV files can also include points, watch time and past tips. Check access levels and cooldowns.',
    adjust: [['Adjust commands', '/app/commands'], ['Check viewer balances', '/app/points?tab=viewers']],
  },
] as const;

export type Service = (typeof services)[number]['id'];
