export const glyphs = {
  search: (
    <>
      <circle cx="7" cy="7" r="4.5" />
      <path d="M10.5 10.5 14 14" />
    </>
  ),
  term: <path d="M3 4.5l3.5 3.5L3 11.5M8 12h5" />,
  insp: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1.5" />
      <path d="M10 3v10" />
    </>
  ),
  side: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1.5" />
      <path d="M6 3v10" />
    </>
  ),
  // 右侧面板开关（右栏）与左侧栏开关（side，左栏）互为镜像，不复用
  // 代码分栏：尖括号，避免和右侧面板的分栏图标混淆
  code: <path d="M6 4.5 2.5 8 6 11.5M10 4.5 13.5 8 10 11.5" />,
  // 会话详情：浮动卡片 + 三行内容
  details: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="1.5" />
      <path d="M5 6h6M5 8h6M5 10h3.5" />
    </>
  ),
  focus: <path d="M3 6V3h3M10 3h3v3M13 10v3h-3M6 13H3v-3" />,
  plus: <path d="M8 3.5v9M3.5 8h9" />,
  x: <path d="M4.5 4.5l7 7M11.5 4.5l-7 7" />,
  branch: (
    <>
      <circle cx="5" cy="4" r="1.5" />
      <circle cx="5" cy="12" r="1.5" />
      <circle cx="11" cy="6" r="1.5" />
      <path d="M5 5.5v5M11 7.5c0 2-2 2.5-6 3" />
    </>
  ),
  chev: <path d="M6 4l4 4-4 4" />,
  down: <path d="M4.5 6.5 8 10l3.5-3.5" />,
  more: (
    <>
      <circle cx="4" cy="8" r=".9" />
      <circle cx="8" cy="8" r=".9" />
      <circle cx="12" cy="8" r=".9" />
    </>
  ),
  gear: (
    <>
      <circle cx="8" cy="8" r="2.2" />
      <path d="M8 2v1.6M8 12.4V14M2 8h1.6M12.4 8H14M3.8 3.8l1.1 1.1M11.1 11.1l1.1 1.1M3.8 12.2l1.1-1.1M11.1 4.9l1.1-1.1" />
    </>
  ),
  filter: <path d="M3 4h10M5 8h6M7 12h2" />,
  sun: (
    <>
      <circle cx="8" cy="8" r="2.8" />
      <path d="M8 1.8v1.4M8 12.8v1.4M1.8 8h1.4M12.8 8h1.4M3.6 3.6l1 1M11.4 11.4l1 1M3.6 12.4l1-1M11.4 4.6l1-1" />
    </>
  ),
  moon: <path d="M13 10A5.5 5.5 0 0 1 6 3a5.5 5.5 0 1 0 7 7z" />,
  check: <path d="M3.5 8.5l3 3 6-7" />,
  spark: <path d="M8 2.5v3M8 10.5v3M2.5 8h3M10.5 8h3" />,
  copy: (
    <>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.3" />
      <path d="M10.5 5.5V3.8c0-.7-.6-1.3-1.3-1.3H3.8c-.7 0-1.3.6-1.3 1.3v5.4c0 .7.6 1.3 1.3 1.3h1.7" />
    </>
  ),
  retry: <path d="M13 8a5 5 0 1 1-1.5-3.5M13 3v2.5h-2.5" />,
  undo: <path d="M5.5 4.5 3 7l2.5 2.5M3 7h6.5a3.5 3.5 0 0 1 0 7H7" />,
  clip: (
    <path d="M11.5 7.5 7 12a2.8 2.8 0 0 1-4-4l5-5a1.9 1.9 0 0 1 2.7 2.7L5.8 10.6a.9.9 0 0 1-1.3-1.3L9 4.8" />
  ),
  review: <path d="M3 3.5h10M3 8h6M3 12.5h4M11 10.5l1.5 1.5 2.5-3" />,
  folder: (
    <path d="M2.5 4.5c0-.6.4-1 1-1h3l1.5 1.5h4.5c.6 0 1 .4 1 1v5.5c0 .6-.4 1-1 1h-9c-.6 0-1-.4-1-1z" />
  ),
  edit: <path d="M9.5 3.5h-6v9h9v-6M7 9l.5-2 5-5 1.5 1.5-5 5z" />,
  commit: (
    <>
      <circle cx="8" cy="8" r="2.3" />
      <path d="M2 8h3.7M10.3 8H14" />
    </>
  ),
  file: (
    <>
      <path d="M4 2.5h5l3 3v8H4z" />
      <path d="M9 2.5v3h3" />
    </>
  ),
  tree: (
    <>
      <path d="M4 3v10M4 6h4a2 2 0 0 0 2-2M4 10h4a2 2 0 0 1 2 2" />
      <circle cx="11.5" cy="3.8" r="1.3" />
      <circle cx="11.5" cy="12.2" r="1.3" />
    </>
  ),
  inbox: (
    <>
      <path d="M2.5 9.5 4.3 4c.1-.3.4-.5.7-.5h6c.3 0 .6.2.7.5l1.8 5.5v3c0 .6-.4 1-1 1h-9c-.6 0-1-.4-1-1z" />
      <path d="M2.5 9.5h3l1 1.5h3l1-1.5h3" />
    </>
  ),
  note: (
    <>
      <path d="M4 2.5h8v11H4z" />
      <path d="M6 5.5h4M6 8h4M6 10.5h2" />
    </>
  ),
  clock: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 5v3.2l2 1.3" />
    </>
  ),
  board: (
    <>
      <rect x="2.5" y="3" width="3" height="10" rx=".8" />
      <rect x="6.5" y="3" width="3" height="6.5" rx=".8" />
      <rect x="10.5" y="3" width="3" height="8" rx=".8" />
    </>
  ),
  stop: <rect x="4.5" y="4.5" width="7" height="7" rx="1.2" />,
  info: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M8 7.2v3.6M8 5.2v.1" />
    </>
  ),
  arrowdown: <path d="M8 3v9.5M4.5 9 8 12.5 11.5 9" />,
  cmd: <path d="M5 3.5 11 12.5" />,
  layers: (
    <>
      <path d="M8 2.5 14 6 8 9.5 2 6z" />
      <path d="M2 10l6 3.5 6-3.5" />
    </>
  ),
  shield: (
    <>
      <path d="M8 2.2 13 4v4c0 3-2.2 5.2-5 6-2.8-.8-5-3-5-6V4z" />
      <path d="M8 5.5v3M8 10.6v.1" />
    </>
  ),
  // 权限四档：只读（锁）/ 逐项审批（举手询问 = 对话框）/ 自动审批（盾牌打勾）/ 完全访问（开锁）
  lock: (
    <>
      <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
    </>
  ),
  shieldok: (
    <>
      <path d="M8 2.2 13 4v4c0 3-2.2 5.2-5 6-2.8-.8-5-3-5-6V4z" />
      <path d="M5.8 8.1 7.4 9.7l2.9-3.1" />
    </>
  ),
  unlock: (
    <>
      <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" />
      <path d="M5.5 7V5a2.5 2.5 0 0 1 4.8-1" />
    </>
  ),
  wrap: <path d="M2.5 4h11M2.5 8h9a2 2 0 0 1 0 4H8M9.5 10.5 8 12l1.5 1.5M2.5 12h3" />,
  comment: <path d="M3 3.5h10v7H7l-3 2.5v-2.5H3z" />,
  at: (
    <>
      <circle cx="8" cy="8" r="2.3" />
      <path d="M10.3 8v1a1.7 1.7 0 0 0 3.4 0V8A5.7 5.7 0 1 0 11 12.9" />
    </>
  ),
  pin: <path d="M9.5 2.5 13.5 6.5l-2 .5-2.5 2.5.5 3-1 1-3-3-3 3M5.5 7.5 9 4l-.5-1.5" />,
  globe: (
    <>
      <circle cx="8" cy="8" r="5.5" />
      <path d="M2.5 8h11M8 2.5c1.6 1.6 2.3 3.4 2.3 5.5S9.6 11.9 8 13.5C6.4 11.9 5.7 10.1 5.7 8S6.4 4.1 8 2.5z" />
    </>
  ),
  rel: (
    <>
      <circle cx="4" cy="4" r="1.5" />
      <circle cx="4" cy="12" r="1.5" />
      <circle cx="12" cy="12" r="1.5" />
      <path d="M4 5.5v5M5.5 12h5M4 8c0 2.5 2 4 6.5 4" />
    </>
  ),
  gauge: (
    <>
      <path d="M2.8 11.5a5.5 5.5 0 1 1 10.4 0" />
      <path d="M8 9l2.5-3" />
    </>
  ),
  trash: <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" />,
  volta: (
    <>
      <path d="M3 12.5 7 8.5 9.5 11 13 4" />
      <circle cx="13" cy="4" r="1.2" fill="currentColor" stroke="none" />
    </>
  ),
  download: <path d="M8 2.5v7.5M5 7.5 8 10.5 11 7.5M3 13h10" />,
  upload: <path d="M8 10.5V3M5 5.5 8 2.5 11 5.5M3 13h10" />,
  pr: (
    <>
      <circle cx="4.5" cy="4" r="1.5" />
      <circle cx="4.5" cy="12" r="1.5" />
      <circle cx="11.5" cy="12" r="1.5" />
      <path d="M4.5 5.5v5M7.5 4h2.5a1.5 1.5 0 0 1 1.5 1.5v5M9 2.5 7.5 4 9 5.5" />
    </>
  ),
  external: (
    <>
      <path d="M9 3h4v4M13 3 7.5 8.5M12 9.5V12a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h2.5" />
    </>
  ),
  think: (
    <>
      <path d="M6 12.5h4M6.5 14h3" />
      <path d="M8 2.5a4 4 0 0 0-2.4 7.2c.5.4.9 1 .9 1.6v.2h3v-.2c0-.6.4-1.2.9-1.6A4 4 0 0 0 8 2.5z" />
    </>
  ),
  thumbup: (
    <>
      <path d="M5 7v6.5H3a.5.5 0 0 1-.5-.5V7.5A.5.5 0 0 1 3 7h2z" />
      <path d="M5 7l2.4-4.3a1.2 1.2 0 0 1 2.2.8L9 6.5h3.3a1.2 1.2 0 0 1 1.2 1.4l-.9 4.6a1.2 1.2 0 0 1-1.2 1H5" />
    </>
  ),
  thumbdown: (
    <>
      <path d="M5 9V2.5H3a.5.5 0 0 0-.5.5v5.5a.5.5 0 0 0 .5.5h2z" />
      <path d="M5 9l2.4 4.3a1.2 1.2 0 0 0 2.2-.8L9 9.5h3.3a1.2 1.2 0 0 0 1.2-1.4l-.9-4.6a1.2 1.2 0 0 0-1.2-1H5" />
    </>
  ),
}
