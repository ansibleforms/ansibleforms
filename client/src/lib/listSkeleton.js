/******************************************************************/
/*                                                                */
/*  The lists while they load, as their pages draw them : each    */
/*  list's own columns (AppSkeleton 'table' tableColumns), as     */
/*  wide as they usually are, and as many grey rows as it showed  */
/*  the last time (up to what its pager shows). The start-up      */
/*  screen (lib/pageSkeleton.js), the lists (AppAdminMulti) and   */
/*  the pages with a table of their own (the roles, the audit     */
/*  log) use the same, so the grey list does not change between   */
/*  them, and the real one takes its place without anything       */
/*  moving.                                                       */
/*                                                                */
/*  A list is named by its word in the address (users, ... ;      */
/*  scheduled, stored and system for the jobs' ; ssh/known-hosts  */
/*  for a list in a tab). The jobs list has its own               */
/*  (lib/jobsTableSkeleton.js).                                   */
/*                                                                */
/*  The widths are a wide window's ; in a narrower one the grey   */
/*  columns give way as the real ones do (fitListColumns, the     */
/*  rule of directives/fitColumns.js), and a column a list leaves */
/*  out on a narrow table (hideBelow, config/settings.js) is too. */
/*                                                                */
/******************************************************************/
import BaseUrl from '@/lib/BaseUrl';
import { FIT_MIN, fitRowCount, fitSize, PAGE_SIZES } from '@/lib/tableFit';
import { shareWidths } from '@/directives/fitColumns';

// ------------------------------------------------------------------
// each list's columns, as its page lays them out (measured on a wide screen, 1920px) : each its
// width in px, its label's and its value's widths, where its value sits (end : a number) and what
// it shows - a tick box (check), an icon (icon : Enabled's), a text, a pill (a status, a label),
// the row's menu ; nothing (empty) ; the spacer takes what the columns leave, before the menu
// ------------------------------------------------------------------
export const LIST_COLUMNS = {
  // the profile's : a permission group's (Setting, Description, Your access), the API tokens' (Name,
  // Created, Expires, Last used)
  // (a permission group's own : its columns fit its options)
  'permissions/access': [
    { width: 201, head: 62, cell: 65 },
    { width: 1000, head: 100, cell: 458 },
    { kind: 'spacer' },
    { width: 168, head: 103, kind: 'pill', cell: 94, align: 'end' },
  ],
  'permissions/designer': [
    { width: 179, head: 62, cell: 130 },
    { width: 1147, head: 100, cell: 571 },
    { kind: 'spacer' },
    { width: 168, head: 103, kind: 'pill', cell: 94, align: 'end' },
  ],
  'permissions/jobs': [
    { width: 165, head: 62, cell: 115 },
    { width: 1161, head: 100, cell: 405 },
    { kind: 'spacer' },
    { width: 168, head: 103, kind: 'pill', cell: 94, align: 'end' },
  ],
  'permissions/settings': [
    { width: 201, head: 62, cell: 101 },
    { width: 751, head: 100, cell: 722 },
    { kind: 'spacer' },
    { width: 168, head: 103, kind: 'pill', cell: 94, align: 'end' },
  ],
  tokens: [
    { width: 44, kind: 'check' },
    { width: 103, head: 40, cell: 39 },
    { width: 242, head: 65, cell: 207 },
    { width: 146, head: 61, cell: 111 },
    { width: 145, head: 81, cell: 48 },
    { kind: 'spacer' },
    { width: 56, kind: 'menu' },
  ],
  // the tabs of today's jobs (pages/admin/today-jobs.vue) : a number, a date never give way
  // Form, Schedule, Next Run, -
  'today/scheduled': [
    { width: 248, head: 40, cell: 213 },
    { width: 155, head: 77, cell: 125 },
    { width: 236, head: 74, cell: 207, keep: true },
    { kind: 'spacer' },
  ],
  // ID, Form, Job Type, Start Time, Duration, Launched By, -
  'today/running': [
    { width: 77, head: 18, cell: 26, align: 'end', keep: true },
    { width: 349, head: 40, cell: 268 },
    { width: 128, head: 62, cell: 64, keep: true },
    { width: 246, head: 76, cell: 207, keep: true },
    { width: 135, head: 60, cell: 50, align: 'end', keep: true },
    { width: 170, head: 90, cell: 94 },
    { kind: 'spacer' },
  ],
  'today/paused': [
    { width: 77, head: 18, cell: 26, align: 'end', keep: true },
    { width: 349, head: 40, cell: 268 },
    { width: 128, head: 62, cell: 64, keep: true },
    { width: 246, head: 76, cell: 207, keep: true },
    { width: 135, head: 60, cell: 50, align: 'end', keep: true },
    { width: 170, head: 90, cell: 94 },
    { kind: 'spacer' },
  ],
  // ID, Form, Job Type, Start Time, Launched By, -
  'today/approve': [
    { width: 77, head: 18, cell: 26, align: 'end', keep: true },
    { width: 349, head: 40, cell: 268 },
    { width: 128, head: 62, cell: 64, keep: true },
    { width: 246, head: 76, cell: 207, keep: true },
    { width: 170, head: 90, cell: 94 },
    { kind: 'spacer' },
  ],
  // ID, Form, Job Type, Start Time, End Time, Duration, Launched By, -
  'today/success': [
    { width: 77, head: 18, cell: 26, align: 'end', keep: true },
    { width: 349, head: 40, cell: 268 },
    { width: 128, head: 62, cell: 64, keep: true },
    { width: 246, head: 76, cell: 207, keep: true },
    { width: 246, head: 70, cell: 207, keep: true },
    { width: 135, head: 60, cell: 50, align: 'end', keep: true },
    { width: 170, head: 90, cell: 94 },
    { kind: 'spacer' },
  ],
  'today/failed': [
    { width: 77, head: 18, cell: 26, align: 'end', keep: true },
    { width: 349, head: 40, cell: 268 },
    { width: 128, head: 62, cell: 64, keep: true },
    { width: 246, head: 76, cell: 207, keep: true },
    { width: 246, head: 70, cell: 207, keep: true },
    { width: 135, head: 60, cell: 50, align: 'end', keep: true },
    { width: 170, head: 90, cell: 94 },
    { kind: 'spacer' },
  ],
  // the Summary's failed jobs : Time, Form, Host, Error, Launched By, Job, -
  'summary/failures': [
    { width: 236, head: 33, cell: 207, keep: true },
    { width: 260, head: 40, cell: 213 },
    { width: 130, head: 32, cell: 80 },
    { width: 480, head: 35, cell: 440 },
    { width: 170, head: 90, cell: 94 },
    { width: 77, head: 25, cell: 26, align: 'end', keep: true },
    { kind: 'spacer' },
  ],
  // -, Username, Source, Description, Email, Last Sign-In, Groups, Roles, -, -
  users: [
    { width: 44, kind: 'check' },
    { width: 239, head: 81, cell: 55 },
    { width: 178, head: 58, cell: 41 },
    { width: 239, head: 100, cell: 204 },
    { width: 239, head: 43, cell: 193 },
    { width: 239, head: 100, cell: 8 },
    { width: 137, head: 60, cell: 10, align: 'end' },
    { width: 122, head: 45, cell: 10, align: 'end' },
    { kind: 'spacer' },
    { width: 56, kind: 'menu' },
  ],
  // -, Name, Source, Description, Users, Roles, -, -
  groups: [
    { width: 44, kind: 'check' },
    { width: 378, head: 40, cell: 68 },
    { width: 178, head: 58, cell: 41 },
    { width: 377, head: 100, cell: 204 },
    { width: 123, head: 46, cell: 10, align: 'end' },
    { width: 122, head: 45, cell: 8, align: 'end' },
    { kind: 'spacer' },
    { width: 56, kind: 'menu' },
  ],
  // User, Delegate to, Start, End, Comment, -, -
  delegations: [
    { width: 239, head: 40, cell: 90 },
    { width: 239, head: 85, cell: 90 },
    { width: 137, head: 40, cell: 80 },
    { width: 137, head: 30, cell: 80 },
    { width: 377, head: 75, cell: 160 },
    { kind: 'spacer' },
    { width: 56, kind: 'menu' },
  ],
  // -, Name, Description, Users, Groups, -, -
  roles: [
    { width: 44, kind: 'check' },
    { width: 183, head: 40, kind: 'pill', cell: 148 },
    { width: 471, head: 100, cell: 436 },
    { width: 123, head: 46, cell: 20, align: 'end' },
    { width: 137, head: 60, cell: 20, align: 'end' },
    { kind: 'spacer' },
    { width: 56, kind: 'menu' },
  ],
  // -, Enabled, Name, Branch, Folder, Head, Description, Pull, Push, -, -
  repositories: [
    { width: 44, kind: 'check' },
    { width: 130, head: 67, kind: 'icon' },
    { width: 198, head: 40, cell: 107 },
    { width: 123, head: 60, cell: 40, hideBelow: 740 },
    { width: 120, head: 56, cell: 8, hideBelow: 740 },
    { width: 106, head: 38, cell: 71, hideBelow: 900 },
    { width: 417, head: 100, cell: 305 },
    { width: 125, head: 34, kind: 'pill', cell: 91 },
    { width: 168, head: 37, kind: 'pill', cell: 91 },
    { kind: 'spacer' },
    { width: 56, kind: 'menu' },
  ],
  // -, Enabled, Name, Address, Description, -, -
  registries: [
    { width: 44, kind: 'check' },
    { width: 130, head: 67, kind: 'icon' },
    { width: 119, head: 40, cell: 84 },
    { width: 218, head: 68, cell: 184 },
    { width: 164, head: 100, cell: 122 },
    { kind: 'spacer' },
    { width: 56, kind: 'menu' },
  ],
  // -, Enabled, Name, Type, Description, Used By, -, -
  credentials: [
    { width: 44, kind: 'check' },
    { width: 130, head: 67, kind: 'icon' },
    { width: 213, head: 40, cell: 121 },
    { width: 188, head: 34, cell: 43 },
    { width: 681, head: 100, cell: 325 },
    { width: 139, head: 62, cell: 10, align: 'end' },
    { kind: 'spacer' },
    { width: 56, kind: 'menu' },
  ],
  // -, Enabled, Name, Type, Description, -, -
  'secret-stores': [
    { width: 44, kind: 'check' },
    { width: 130, head: 67, kind: 'icon' },
    { width: 163, head: 40, cell: 76 },
    { width: 331, head: 34, cell: 128 },
    { width: 417, head: 100, cell: 342 },
    { kind: 'spacer' },
    { width: 56, kind: 'menu' },
  ],
  // -, Enabled, Name, Type, Description, Database, -, -
  databases: [
    { width: 44, kind: 'check' },
    { width: 130, head: 67, kind: 'icon' },
    { width: 160, head: 40, cell: 125 },
    { width: 97, head: 34, cell: 55 },
    { width: 360, head: 100, cell: 325 },
    { width: 139, head: 76, cell: 45 },
    { kind: 'spacer' },
    { width: 56, kind: 'menu' },
  ],
  // Time, Runner, Most At Once, Time With Jobs Waiting, Time Disconnected, Finished Jobs, Failed, -
  'runner-hours': [
    { width: 242, head: 33, cell: 207, keep: true },
    { width: 130, head: 55, cell: 70 },
    { width: 167, head: 112, cell: 46, align: 'end', keep: true },
    { width: 261, head: 196, cell: 19, align: 'end', keep: true },
    { width: 225, head: 160, cell: 19, align: 'end', keep: true },
    { width: 177, head: 112, cell: 10, align: 'end', keep: true },
    { width: 114, head: 53, cell: 10, align: 'end', keep: true },
    { kind: 'spacer' },
  ],
  // Time, Builder, Most At Once, Time With Jobs Waiting, Time Disconnected, Finished Jobs, Failed, -
  'builder-hours': [
    { width: 242, head: 33, cell: 207, keep: true },
    { width: 130, head: 60, cell: 90 },
    { width: 167, head: 112, cell: 46, align: 'end', keep: true },
    { width: 261, head: 196, cell: 19, align: 'end', keep: true },
    { width: 225, head: 160, cell: 19, align: 'end', keep: true },
    { width: 177, head: 112, cell: 10, align: 'end', keep: true },
    { width: 114, head: 53, cell: 10, align: 'end', keep: true },
    { kind: 'spacer' },
  ],
  // -, Enabled, Name, Type, Description, -, -
  runners: [
    { width: 44, kind: 'check' },
    { width: 130, head: 67, kind: 'icon' },
    { width: 158, head: 40, cell: 100 },
    { width: 222, head: 34, cell: 137 },
    { width: 336, head: 100, cell: 239 },
    { kind: 'spacer' },
    { width: 56, kind: 'menu' },
  ],
  // -, Enabled, Name, Description, -, -
  builders: [
    { width: 44, kind: 'check' },
    { width: 130, head: 67, kind: 'icon' },
    { width: 125, head: 40, cell: 90 },
    { width: 342, head: 100, cell: 307 },
    { kind: 'spacer' },
    { width: 56, kind: 'menu' },
  ],
  // -, Enabled, Name, Description, -, -
  ldap: [
    { width: 44, kind: 'check' },
    { width: 130, head: 67, kind: 'icon' },
    { width: 155, head: 40, cell: 120 },
    { width: 164, head: 100, cell: 8 },
    { kind: 'spacer' },
    { width: 56, kind: 'menu' },
  ],
  // -, Enabled, Name, Type, Description, -, -
  sso: [
    { width: 44, kind: 'check' },
    { width: 130, head: 67, kind: 'icon' },
    { width: 170, head: 40, cell: 135 },
    { width: 178, head: 34, cell: 143 },
    { width: 370, head: 100, cell: 336 },
    { kind: 'spacer' },
    { width: 56, kind: 'menu' },
  ],
  // -, Enabled, Version, Title, Published By, Published, Acceptances, -, -
  disclaimer: [
    { width: 44, kind: 'check' },
    { width: 130, head: 67, kind: 'icon' },
    { width: 128, head: 64, cell: 10 },
    { width: 194, head: 38, cell: 159 },
    { width: 172, head: 109, cell: 76 },
    { width: 242, head: 83, cell: 207 },
    { width: 183, head: 106, cell: 10, align: 'end' },
    { kind: 'spacer' },
    { width: 56, kind: 'menu' },
  ],
  // -, Enabled, Message, Type, Start Date, End Date, Created By, -, -
  announcements: [
    { width: 44, kind: 'check' },
    { width: 130, head: 67, kind: 'icon' },
    { width: 493, head: 69, cell: 389 },
    { width: 109, head: 34, kind: 'pill', cell: 67 },
    { width: 152, head: 89, cell: 8 },
    { width: 136, head: 72, cell: 8 },
    { width: 154, head: 90, cell: 76, hideBelow: 1200 },
    { kind: 'spacer' },
    { width: 56, kind: 'menu' },
  ],
  // -, Enabled, Name, Type, Description, -, -
  notifications: [
    { width: 44, kind: 'check' },
    { width: 130, head: 67, kind: 'icon' },
    { width: 142, head: 40, cell: 74 },
    { width: 148, head: 34, cell: 33 },
    { width: 425, head: 100, cell: 335 },
    { kind: 'spacer' },
    { width: 56, kind: 'menu' },
  ],
  // -, Enabled, Name, Description, Protocol, Receives, Level, -, -
  syslog: [
    { width: 44, kind: 'check' },
    { width: 130, head: 67, kind: 'icon' },
    { width: 103, head: 40, cell: 8 },
    { width: 164, head: 100, cell: 8 },
    { width: 143, head: 79, cell: 8, hideBelow: 740 },
    { width: 134, head: 70, cell: 8 },
    { width: 106, head: 42, cell: 8, hideBelow: 900 },
    { kind: 'spacer' },
    { width: 56, kind: 'empty' },
  ],
  // -, Enabled, Name, Collector URL, Description, Jobs traced, -, -
  tracing: [
    { width: 44, kind: 'check' },
    { width: 130, head: 67, kind: 'icon' },
    { width: 103, head: 40, cell: 60 },
    { width: 242, head: 112, cell: 200 },
    { width: 164, head: 100, cell: 8 },
    { width: 209, head: 136, cell: 28, align: 'end', hideBelow: 900 },
    { kind: 'spacer' },
    { width: 56, kind: 'menu' },
  ],
  // -, Enabled, Label, -, -
  labels: [
    { width: 44, kind: 'check' },
    { width: 130, head: 67, kind: 'icon' },
    { width: 142, head: 43, kind: 'pill', cell: 107 },
    { kind: 'spacer' },
    { width: 56, kind: 'menu' },
  ],
  // -, Folder, Date, Description, -, -
  backups: [
    { width: 44, kind: 'check' },
    { width: 177, head: 56, cell: 143 },
    { width: 242, head: 35, cell: 207 },
    { width: 268, head: 100, cell: 212 },
    { kind: 'spacer' },
    { width: 56, kind: 'menu' },
  ],
  // Time, -, User, Action, Outcome, Ip, -
  'audit-log': [
    { width: 256, head: 33, cell: 221, keep: true },
    { width: 28, kind: 'empty' },
    { width: 91, head: 36, cell: 50 },
    { width: 322, head: 54, cell: 140 },
    { width: 144, head: 72, kind: 'pill', cell: 70, keep: true },
    { width: 160, head: 16, cell: 76, keep: true },
    { kind: 'spacer' },
  ],
  // Time, Level, Message, -
  'server-log': [
    { width: 256, head: 33, cell: 221, keep: true },
    { width: 144, head: 40, kind: 'pill', cell: 64, keep: true },
    { width: 904, head: 62, cell: 520 },
    { kind: 'spacer' },
  ],
  // Time, -, Host, Changes, Tasks, Form, Launched By, Approved By, Job, -
  'host-changes': [
    { width: 256, head: 33, cell: 221, keep: true },
    { width: 28, kind: 'empty' },
    { width: 120, head: 34, cell: 60 },
    { width: 118, head: 62, cell: 10, align: 'end', keep: true },
    { width: 360, head: 40, cell: 320 },
    { width: 240, head: 40, cell: 180 },
    { width: 160, head: 90, cell: 94 },
    { width: 160, head: 90, cell: 8 },
    { width: 84, head: 24, cell: 26, align: 'end', keep: true },
    { kind: 'spacer' },
  ],
  // Time, -, Host, Failures, Tasks, Error, Form, Launched By, Job, -
  'host-failures': [
    { width: 256, head: 33, cell: 221, keep: true },
    { width: 28, kind: 'empty' },
    { width: 150, head: 34, cell: 100 },
    { width: 108, head: 56, cell: 10, align: 'end', keep: true },
    { width: 260, head: 40, cell: 220 },
    { width: 360, head: 34, cell: 320 },
    { width: 200, head: 40, cell: 150 },
    { width: 160, head: 90, cell: 94 },
    { width: 84, head: 24, cell: 26, align: 'end', keep: true },
    { kind: 'spacer' },
  ],
  // Time, Form, Approval, Decided By, On Behalf Of, Waited, Outcome, Comment, Job, -
  approvals: [
    { width: 256, head: 33, cell: 221, keep: true },
    { width: 200, head: 40, cell: 130 },
    { width: 240, head: 66, cell: 180 },
    { width: 150, head: 76, cell: 60 },
    { width: 150, head: 88, cell: 8 },
    { width: 118, head: 52, cell: 56, align: 'end', keep: true },
    { width: 125, head: 72, kind: 'pill', cell: 76, keep: true },
    { width: 220, head: 74, cell: 8 },
    { width: 84, head: 24, cell: 26, align: 'end', keep: true },
    { kind: 'spacer' },
  ],
  // Time, Channel, Type, Event, Form, Recipients, Outcome, Reason, Job, -
  'observability/notifications': [
    { width: 256, head: 33, cell: 221, keep: true },
    { width: 140, head: 62, cell: 90 },
    { width: 100, head: 34, cell: 40, keep: true },
    { width: 130, head: 42, cell: 70 },
    { width: 220, head: 40, cell: 170 },
    { width: 220, head: 74, cell: 170 },
    { width: 125, head: 72, kind: 'pill', cell: 70, keep: true },
    { width: 160, head: 56, cell: 110 },
    { width: 84, head: 24, cell: 26, align: 'end', keep: true },
    { kind: 'spacer' },
  ],
  // Time, Repository, Action, Started By, Duration, Status, Reason, -
  'observability/repositories': [
    { width: 256, head: 33, cell: 221, keep: true },
    { width: 180, head: 74, cell: 110 },
    { width: 100, head: 46, cell: 32, keep: true },
    { width: 160, head: 74, cell: 60 },
    { width: 118, head: 62, cell: 36, align: 'end', keep: true },
    { width: 125, head: 44, kind: 'pill', cell: 76, keep: true },
    { width: 360, head: 52, cell: 200 },
    { kind: 'spacer' },
  ],
  // Form, Runs, Failed, Success Rate, Average Duration, Longest, Average Wait, Users, Most Run By, Last Run, -
  'form-runs': [
    { width: 260, head: 40, cell: 200 },
    { width: 84, head: 34, cell: 18, align: 'end', keep: true },
    { width: 96, head: 44, cell: 10, align: 'end', keep: true },
    { width: 136, head: 92, cell: 40, align: 'end', keep: true },
    { width: 172, head: 128, cell: 50, align: 'end', keep: true },
    { width: 110, head: 60, cell: 50, align: 'end', keep: true },
    { width: 140, head: 96, cell: 20, align: 'end', keep: true },
    { width: 92, head: 42, cell: 10, align: 'end', keep: true },
    { width: 150, head: 90, cell: 94 },
    { width: 246, head: 62, cell: 207, keep: true },
    { kind: 'spacer' },
  ],
  // -, Enabled, Name, Form, Schedule, Last Run, Next Run, Status, -, -
  scheduled: [
    { width: 44, kind: 'check' },
    { width: 130, head: 67, kind: 'icon' },
    { width: 228, head: 40, cell: 199 },
    { width: 228, head: 40, cell: 173 },
    { width: 228, head: 77, cell: 199 },
    { width: 228, head: 72, cell: 199, hideBelow: 1200 },
    { width: 228, head: 74, cell: 199 },
    { width: 125, head: 54, kind: 'pill', cell: 91 },
    { kind: 'spacer' },
    { width: 56, kind: 'menu' },
  ],
  // -, Name, Form, User, Visibility, Created At, Expires At, Last Used, -, -
  stored: [
    { width: 44, kind: 'check' },
    { width: 241, head: 40, cell: 194 },
    { width: 241, head: 40, cell: 173 },
    { width: 142, head: 36, cell: 93 },
    { width: 140, head: 76, cell: 56 },
    { width: 241, head: 90, cell: 207 },
    { width: 241, head: 85, cell: 48 },
    { width: 145, head: 81, cell: 8 },
    { kind: 'spacer' },
    { width: 56, kind: 'menu' },
  ],
  // Enabled, Name, Schedule, Last Run, Next Run, Status, -
  system: [
    { width: 130, head: 67, kind: 'icon' },
    { width: 257, head: 40, cell: 186 },
    { width: 223, head: 77, cell: 131 },
    { width: 242, head: 72, cell: 207, hideBelow: 1200 },
    { width: 242, head: 74, cell: 207 },
    { width: 125, head: 54, kind: 'pill', cell: 91 },
    { kind: 'spacer' },
  ],
  // Time, Average, Highest, Highest At, Time Above 90%, - (the Resources pages with one node)
  compute: [
    { width: 242, head: 33, cell: 207, keep: true },
    { width: 122, head: 71, cell: 46, align: 'end', keep: true },
    { width: 138, head: 67, cell: 46, align: 'end', keep: true },
    { width: 246, head: 92, cell: 207, keep: true },
    { width: 194, head: 133, cell: 19, align: 'end', keep: true },
    { kind: 'spacer' },
  ],
  // the same, AnsibleForms Share last
  memory: [
    { width: 242, head: 33, cell: 207, keep: true },
    { width: 122, head: 71, cell: 56, align: 'end', keep: true },
    { width: 138, head: 67, cell: 56, align: 'end', keep: true },
    { width: 246, head: 92, cell: 207, keep: true },
    { width: 239, head: 178, cell: 30, align: 'end', keep: true },
    { kind: 'spacer' },
  ],
  // Time, Path Or Host, Direction, Requests, Failed, Average Time, -
  network: [
    { width: 242, head: 33, cell: 207, keep: true },
    { width: 420, head: 114, cell: 260 },
    { width: 135, head: 84, cell: 66, keep: true },
    { width: 132, head: 81, cell: 30, align: 'end', keep: true },
    { width: 114, head: 53, cell: 12, align: 'end', keep: true },
    { width: 185, head: 114, cell: 40, align: 'end', keep: true },
    { kind: 'spacer' },
  ],
  // Last Change, Folder, Size, Share Of Disk, Free Space, Files, Path, -
  storage: [
    { width: 246, head: 88, cell: 207, keep: true },
    { width: 190, head: 50, cell: 90 },
    { width: 110, head: 32, cell: 70, align: 'end', keep: true },
    { width: 142, head: 98, cell: 45, align: 'end', keep: true },
    { width: 128, head: 84, cell: 75, align: 'end', keep: true },
    { width: 84, head: 34, cell: 30, align: 'end', keep: true },
    { width: 420, head: 32, cell: 380 },
    { kind: 'spacer' },
  ],
  // -, Host Entry, -, -
  'ssh/known-hosts': [
    { width: 44, kind: 'check' },
    { width: 1394, head: 93, cell: 1365 },
    { kind: 'spacer' },
    { width: 56, kind: 'menu' },
  ],
};

// the pager's sizes (components/BsPagination.vue), and the rows drawn for a list never read in this
// tab
const SIZES = PAGE_SIZES;
const FIRST_ROWS = 8;
// (a user's API tokens : one, most have one or none)
// (the SSH known hosts : every server ever reached, most often more than a page : a full page,
// the pager's on this window)
const FIRST_TIME = {
  'topology/builders': 1,
  'topology/controllers': 1,
  'topology/runners': 3,
  // the Summary : nothing to look at, its lists full
  tokens: 1,
  'ssh/known-hosts': Infinity,
  'audit-log': Infinity,
  'server-log': Infinity,
};
// a row's height and where the rows start on a usual window (measured : the header, the title
// line, the table's head), and the room under them (the range and the pager)
const ROW_HEIGHT = 37;
const ROWS_TOP = 367;
const PAGER_ROOM = 70;
// the rows each list showed last, kept for the tab (a reload too)
const STORED = 'af_list_rows';

/**
 * The list an address shows : its word (users, scheduled, ssh/known-hosts) ; none for a record's
 * page or any other.
 *
 * Args:
 *   path (string): the address, with or without the app's base.
 *
 * Returns:
 *   string|null: the list's word when it has its columns here, else null.
 */
export function listKindAt(path) {
  const clean = (path.startsWith(BaseUrl) ? path.slice(BaseUrl.length) : path).replace(/\/+$/, '');
  const m =
    clean.match(/^\/(?:settings|observability)\/([a-z-]+(?:\/known-hosts)?)$/) ||
    clean.match(/^\/jobs\/(scheduled|stored|system)$/);
  return m && LIST_COLUMNS[m[1]] ? m[1] : null;
}

/**
 * A list's columns.
 *
 * Args:
 *   kind (string|null): the list's word.
 *
 * Returns:
 *   Array|null: its columns ; null for a list not known here (the usual three bars a row).
 */
// the account's tabs (Profile > Account) : the Users, Groups and Roles lists' own columns, read
// only - no tick box, no row menu
const readOnly = (columns) => columns.filter((c) => c.kind !== 'check' && c.kind !== 'menu');
LIST_COLUMNS['account/user'] = readOnly(LIST_COLUMNS.users);
LIST_COLUMNS['account/groups'] = readOnly(LIST_COLUMNS.groups);
LIST_COLUMNS['account/roles'] = readOnly(LIST_COLUMNS.roles);

export function listColumns(kind) {
  return (kind && LIST_COLUMNS[kind]) || null;
}

// the least a column that gives way shrinks to (12 characters of a cell, directives/fitColumns.js)
// and the room a header takes beyond its words (its padding, its sort arrow) : measured on the page
const LEAST_WIDTH = 97;
const HEAD_ROOM = 55;
// the columns that keep their width : a tick box, a row's menu, an empty one, the spacer
const KEEPS = ['check', 'menu', 'empty', 'spacer'];
// the pixels the measured widths may be off by (each rounded) : a table that much too wide still
// fits, as the real one does
const ROUNDING = 4;

/**
 * A list's columns in the room there is, as its table lays them out (directives/fitColumns.js) :
 * those it leaves out on a narrow table gone (hideBelow) ; each its own width when they all fit,
 * else the wide ones sharing what the others leave, none under 12 characters nor its header.
 *
 * Args:
 *   columns (Array|null): the columns, { width, head, kind, hideBelow, keep }.
 *   room (number): the table's width, in px ; 0 when not known yet (the columns as they are).
 *
 * Returns:
 *   Array|null: the columns, with the widths they take.
 */
export function fitListColumns(columns, room) {
  if (!columns || !(room > 0)) return columns;
  const shown = columns.filter((c) => !(c.hideBelow && room < c.hideBelow));
  // a column kept at its width (a date, a status : data-fit-keep) does not give way either
  const flex = shown.map((c, i) => i).filter((i) => !KEEPS.includes(shown[i].kind) && !shown[i].keep);
  const kept = shown.reduce((sum, c, i) => sum + (flex.includes(i) ? 0 : c.width || 0), 0);
  const natural = flex.map((i) => shown[i].width || 0);
  if (natural.reduce((a, b) => a + b, 0) <= room - kept + ROUNDING) return shown;
  const shared = shareWidths(natural, room - kept);
  if (!shared) return shown;
  return shown.map((c, i) => {
    const k = flex.indexOf(i);
    // the spacer : no room left for it
    if (c.kind === 'spacer') return { ...c, width: 0, squeezed: true };
    if (k < 0) return c;
    return { ...c, width: Math.max(shared[k], Math.min(c.width || 0, LEAST_WIDTH), (c.head || 0) + HEAD_ROOM) };
  });
}

/**
 * The rows each list showed last.
 *
 * Returns:
 *   Object: the rows, by list.
 */
function storedRows() {
  try {
    return JSON.parse(sessionStorage.getItem(STORED) || '{}') || {};
  } catch {
    return {};
  }
}

/**
 * Remembers how many rows a list shows, and has in all, for its grey rows and its grey Select all
 * the next time it loads.
 *
 * Args:
 *   kind (string|null): the list's word.
 *   count (number): the rows it shows.
 *   total (number|undefined): the rows it has (Select all's count) ; kept as it was when not given.
 */
export function rememberListRows(kind, count, total) {
  if (!kind || !Number.isFinite(count)) return;
  try {
    const rows = { ...storedRows(), [kind]: count };
    if (Number.isFinite(total)) rows[`${kind}#total`] = total;
    sessionStorage.setItem(STORED, JSON.stringify(rows));
  } catch {
    // a full or blocked storage : the next load draws the usual rows
  }
}

/**
 * Remembers how many rows a list has that can be ticked (its Select all's count), alone.
 *
 * Args:
 *   kind (string): the list's word.
 *   total (number): the rows.
 */
export function rememberListTotal(kind, total) {
  if (!kind || !Number.isFinite(total)) return;
  try {
    sessionStorage.setItem(STORED, JSON.stringify({ ...storedRows(), [`${kind}#total`]: total }));
  } catch {
    // a full or blocked storage : a digit the next time
  }
}

/**
 * How many rows a list had in all the last time (its Select all's count).
 *
 * Args:
 *   kind (string|null): the list's word.
 *
 * Returns:
 *   number|null: the rows ; null when not read in this tab.
 */
export function listTotal(kind) {
  const total = kind ? storedRows()[`${kind}#total`] : undefined;
  return Number.isFinite(total) ? total : null;
}

/**
 * Whether a list had no rows the last time (its table then shows its empty line).
 *
 * Args:
 *   kind (string|null): the list's word.
 *
 * Returns:
 *   boolean: true when it showed none.
 */
export function listIsEmpty(kind) {
  // its table reports one row drawn even then (the line saying there is none) : its total tells
  return !!kind && storedRows()[`${kind}#total`] === 0;
}

/**
 * How many grey rows a list draws : as many as it had the last time, never more than its pager shows
 * on this window (lib/tableFit.js), at least one ; the usual ones for a list never read in this tab.
 *
 * Args:
 *   kind (string|null): the list's word.
 *   height (number): the window's height, in px.
 *
 * Returns:
 *   number: the rows.
 */
export function listSkeletonRows(kind, height = typeof window !== 'undefined' ? window.innerHeight : 800) {
  const last = kind ? storedRows()[kind] : undefined;
  // the rows it showed : its pager's page already (a size picked, 20 on a window that fits 10)
  if (Number.isFinite(last)) return Math.max(1, last);
  // never read : the usual ones, as many as a page holds on this window at most
  return pagedRows(FIRST_TIME[kind] ?? FIRST_ROWS, height);
}

/**
 * The rows a table shows of those it has : never more than its pager shows on this window
 * (lib/tableFit.js), at least one (its "no data" row).
 *
 * Args:
 *   count (number): its rows.
 *   height (number): the window's height, in px.
 *
 * Returns:
 *   number: the rows shown.
 */
export function pagedRows(count, height = typeof window !== 'undefined' ? window.innerHeight : 800) {
  const page = fitSize(fitRowCount(height - ROWS_TOP - PAGER_ROOM, ROW_HEIGHT) ?? FIT_MIN, SIZES);
  return Math.max(1, Math.min(count, page));
}

export default {
  LIST_COLUMNS,
  listKindAt,
  listColumns,
  rememberListRows,
  rememberListTotal,
  listTotal,
  listSkeletonRows,
  listIsEmpty,
  pagedRows,
};
