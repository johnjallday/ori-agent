// Curated, inert building silhouettes shared by the Build Catalog and Workspace Map.
// First steps uses the same artwork for a reviewed activity and the building
// that goes up on Home. Art never grants a blueprint or folder access.
(function () {
  'use strict';

  const BLUEPRINT_VARIANTS = Object.freeze({
    'personal-ops': 'hq',
    'email-ops': 'mail',
    'calendar-ops': 'calendar',
    'research-project': 'research',
    'content-production': 'studio',
    'writing-project': 'studio',
    'daily-briefings': 'briefing',
    'github-ops': 'github',
    travels: 'travel'
  });

  const INTEREST_VARIANTS = Object.freeze({
    audio: 'recording',
    code: 'github',
    notes: 'notebook',
    manuscript: 'documents',
    corpus: 'research',
    finance: 'depot',
    learning: 'briefing',
    travel: 'travel'
  });

  function variantForInterest(id) {
    return Object.hasOwn(INTEREST_VARIANTS, id) ? INTEREST_VARIANTS[id] : '';
  }

  const VARIANTS = Object.freeze({
    // Chat-only neutral cues: no blueprint identity, member count or live state.
    neutral: Object.freeze({
      color: '#789188',
      markup: `
      <path d="M60 22l32 16v36L60 88 28 74V38z" fill="currentColor" opacity=".18"/>
      <path d="M28 38l32 16 32-16M60 54v34M28 38v36l32 14 32-14V38L60 22z" fill="none" stroke="currentColor" stroke-width="2"/>
      <path d="M43 51v10M77 51v10M43 65v8M77 65v8" stroke="currentColor" stroke-width="3"/>
    `
    }),
    district: Object.freeze({
      color: '#789188',
      markup: `
      <path d="M60 8l52 28v28L60 86 8 64V36z" fill="currentColor" opacity=".12"/>
      <path d="M60 8l52 28v28L60 86 8 64V36z" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="4 3"/>
      <path d="M38 29h21l7 7h23v29H38z" fill="currentColor" opacity=".28" stroke="currentColor" stroke-width="2"/>
      <path d="M46 45h34M46 52h34M46 59h22" stroke="currentColor" stroke-width="2"/>
    `
    }),
    support: Object.freeze({
      color: '#789188',
      markup: `
      <path d="M4 22h20l6 6h24v33H4z" fill="currentColor" opacity=".22" stroke="currentColor" stroke-width="2"/>
      <path d="M88 18l24 12v39L88 81 64 69V30zM64 30l24 12 24-12M88 42v39" fill="none" stroke="currentColor" stroke-width="2"/>
      <path d="M39 58h36M61 51l8 7-8 7" stroke="currentColor" stroke-width="3" fill="none"/>
    `
    }),
    hq: Object.freeze({
      color: '#e8b54b',
      markup: `
        <g data-build-part="foundation">
          <path fill="#77573a" d="M5 65l55-18 55 18-55 22z"/>
          <path fill="#f5d592" d="M5 62l55-18 55 18-55 21z"/>
        </g>
        <g data-build-part="walls">
          <path fill="#ffedbc" d="M19 44h82v21l-41 11-41-11z"/>
          <path fill="#c99552" d="M60 48l41-6v23L60 76z"/>
        </g>
        <g data-build-part="roof">
          <path fill="#da8622" d="M12 44l20-18h56l20 18-48 13z"/>
          <path fill="#ffd262" d="M12 44l20-18h56L60 57z"/>
          <path fill="#fff2c4" d="M46 29h28v42l-14 5-14-5z"/>
          <path fill="#efbd69" d="M40 30l20-16 20 16z"/>
          <path stroke="#965327" stroke-width="2" d="M40 30h40"/>
        </g>
        <g data-build-part="finish">
          <path fill="#60422c" d="M25 52l5 1v9l-5-1zm10 3l5 1v9l-5-1zm45 1l5-1v9l-5 1zm10-3l5-1v9l-5 1zM54 74V62a6 6 0 0 1 12 0v12l-6 2z"/>
          <g data-building-emblem="hq" stroke="#714320" stroke-width="2.5" stroke-linecap="round">
            <circle cx="60" cy="42" r="9" fill="#fffef6"/><path d="M60 36v6l4 2" fill="none"/>
          </g>
          <path d="M60 16V2" stroke="#86542b" stroke-width="2"/>
          <path fill="#f39a32" d="M61 2q5-2 10 0t10 0l-4 4 4 4q-5 2-10 0t-10 0z"/>
        </g>`
    }),
    library: Object.freeze({
      color: '#dc92cd',
      markup: `
        <g data-build-part="foundation"><path fill="#754e72" d="M7 63l53-18 53 18-53 22z"/><path fill="#eec6e8" d="M7 60l53-18 53 18-53 21z"/></g>
        <g data-build-part="walls">
          <path fill="#fce4f2" d="M20 36h80v28l-40 12-40-12z"/><path fill="#dda2cf" d="M60 42l40-6v28L60 76z"/>
          <path fill="#60405f" d="M26 44l17 5v16l-17-5zm51 5l17-5v16l-17 5zM51 73V59a9 9 0 0 1 18 0v14l-9 3z"/>
        </g>
        <g data-build-part="roof"><path fill="#a465a0" d="M13 38l47-27 47 27-47 12z"/><path fill="#dc92cd" d="M13 38l47-27v39z"/></g>
        <g data-build-part="finish" data-building-emblem="books">
   <path stroke="#ffcd8a" stroke-width="3" d="M30 48v11m5-8v10m4-8v9m42-9v10m5-13v11m4-13v11"/>
   <g stroke="#634261" stroke-width="2.1" stroke-linejoin="round">
     <rect x="43" y="17" width="10" height="26" rx="1.5" fill="#fff9de"/>
     <rect x="53" y="12" width="10" height="31" rx="1.5" fill="#ffdc99"/>
     <path d="M63 20l9-2.5L79 41l-9 2.5z" fill="#fff9de"/>
     <path d="M44 23h8m2 13h8m3-11 8-2" fill="none"/>
   </g>
 </g>`
    }),
    lab: Object.freeze({
      color: '#64ace1',
      markup: `
        <g data-build-part="foundation"><path fill="#33546f" d="M5 63l55-17 55 17-55 22z"/><path fill="#94c6e6" d="M5 60l55-17 55 17-55 21z"/></g>
        <g data-build-part="walls"><path fill="#d6efff" d="M18 35h84v28L60 76 18 63z"/><path fill="#7fb5df" d="M60 40l42-5v28L60 76z"/><path fill="#263f5c" d="M25 46l21 6v11l-21-6zm43 8l23-7v19l-23 7z"/></g>
        <g data-build-part="roof"><path fill="#346e9e" d="M11 32l49-16 49 16v8L60 54 11 40z"/><path fill="#64ace1" d="M11 32l49-16 49 16-49 14z"/></g>
        <g data-build-part="finish" data-building-emblem="code">
   <rect x="39" y="10" width="42" height="29" rx="4" fill="#effaff" stroke="#294968" stroke-width="2.4"/>
   <path d="M51 20l-5 5 5 5m18-10 5 5-5 5m-7-13-5 15" stroke="#294968" stroke-width="2.8" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
   <path d="M32 49v10m7-8v10m40-10v18" fill="none" stroke="#85c1e8" stroke-width="2"/>
 </g>`
    }),
    house: Object.freeze({
      color: '#75ad98',
      markup: `
        <g data-build-part="foundation"><path fill="#375c54" d="M5 63l55-17 55 17-55 22z"/><path fill="#b1daca" d="M5 60l55-17 55 17-55 21z"/></g>
        <g data-build-part="walls">
          <path fill="#eff6df" d="M20 37h80v27L60 76 20 64z"/><path fill="#a7c9b9" d="M60 46l40-9v27L60 76z"/>
          <path fill="#344d47" d="M28 46l16 5v12l-16-5zm48 5 16-5v12l-16 5zM51 73V59a9 9 0 0 1 18 0v14l-9 3z"/>
        </g>
        <g data-build-part="roof"><path fill="#477d70" d="M12 39l48-28 48 28-48 12z"/><path fill="#82b9a0" d="M12 39l48-28v40z"/></g>
        <g data-build-part="finish"><path fill="#fff5c4" stroke="#34574e" stroke-width="2.5" d="M49 34l11-11 11 11-11 11z"/><path stroke="#c7dfc4" stroke-width="2" d="M36 48v13m48-13v13"/></g>`
    }),
    documents: Object.freeze({
      color: '#ac94df',
      markup: `
        <g data-build-part="foundation"><path fill="#69578c" d="M7 63l53-18 53 18-53 22z"/><path fill="#d4c7f4" d="M7 60l53-18 53 18-53 21z"/></g>
        <g data-build-part="walls">
          <path fill="#eee5ff" d="M20 36h80v28l-40 12-40-12z"/><path fill="#bcaae9" d="M60 42l40-6v28L60 76z"/>
          <path fill="#51457c" d="M26 44l17 5v16l-17-5zm51 5l17-5v16l-17 5zM51 73V59a9 9 0 0 1 18 0v14l-9 3z"/>
        </g>
        <g data-build-part="roof"><path fill="#8971c4" d="M13 38l47-27 47 27-47 12z"/><path fill="#ba9fea" d="M13 38l47-27v39z"/></g>
        <g data-build-part="finish" data-building-emblem="library">
          <path stroke="#fbce84" stroke-width="3" d="M30 48v11m5-8v10m4-8v9m42-9v10m5-13v11m4-13v11"/>
          <path fill="#fff8e9" stroke="#604c93" stroke-width="2" d="M60 31q-7-6-17-4v14q10-2 17 4 7-6 17-4V27q-10-2-17 4v14z"/>
        </g>`
    }),
    downloads: Object.freeze({
      color: '#50b8af',
      markup: `
        <g data-build-part="foundation"><path fill="#245f64" d="M5 63l55-17 55 17-55 22z"/><path fill="#a0e2da" d="M5 60l55-17 55 17-55 21z"/></g>
        <g data-build-part="walls"><path fill="#d0f3e8" d="M18 35h84v28L60 76 18 63z"/><path fill="#82c6bc" d="M60 40l42-5v28L60 76z"/><path fill="#204b51" d="M25 46l21 6v11l-21-6zm43 8l23-7v19l-23 7z"/></g>
        <g data-build-part="roof"><path fill="#217e81" d="M11 32l49-16 49 16v8L60 54 11 40z"/><path fill="#55c4b3" d="M11 32l49-16 49 16-49 14z"/></g>
        <g data-build-part="finish" data-building-emblem="mailroom">
          <rect x="43" y="15" width="34" height="24" rx="3" fill="#fffaed" stroke="#205f61" stroke-width="2"/>
          <path d="M44 18l16 12 16-12" fill="none" stroke="#205f61" stroke-width="2.5"/>
          <path fill="#eab864" d="M83 62h15v10H83z"/><path stroke="#fff1c4" stroke-width="3" d="M90 62v5"/>
        </g>`
    }),
    desktop: Object.freeze({
      color: '#d57551',
      markup: `
        <g data-build-part="foundation"><path fill="#784632" d="M5 62l55-18 55 18-55 23z"/><path fill="#f8cfa8" d="M5 59l55-18 55 18-55 23z"/></g>
        <g data-build-part="walls"><path fill="#ffe1bd" d="M20 37h80v26L60 76 20 63z"/><path fill="#d89570" d="M60 46l40-9v26L60 76z"/><path fill="#724437" d="M27 46l26 9v17l-26-7zm45 8l20-7v11l-20 7z"/></g>
        <g data-build-part="roof"><path fill="#ae5037" d="M78 14h12v23H78zM12 40l22-24 51 8 23 16-48 14z"/><path fill="#e48158" d="M12 40l22-24 26 12 25-4-25 30z"/></g>
        <g data-build-part="finish" data-building-emblem="workbench">
          <path stroke="#f6a560" stroke-width="4" d="M26 56l27 8m-23-6v8m19-3v9"/>
          <circle cx="59" cy="35" r="13" fill="#fff5d8" stroke="#92482e" stroke-width="2"/>
          <path stroke="#8e482c" stroke-width="4" stroke-linecap="round" d="M53 30l12 8m-6-4-5 8"/>
        </g>`
    }),
    briefing: Object.freeze({
      color: '#d08aa7',
      markup: `
        <g data-build-part="foundation">
          <polygon points="60 53 109 70 60 87 11 70" fill="currentColor" opacity=".13" stroke="currentColor" stroke-opacity=".45"/>
        </g>
        <g data-build-part="walls">
          <polygon points="20 45 60 58 60 79 20 66" fill="currentColor" opacity=".4"/>
          <polygon points="100 45 60 58 60 79 100 66" fill="currentColor" opacity=".58"/>
        </g>
        <g data-build-part="roof">
          <polygon points="20 45 60 32 100 45 60 59" fill="currentColor" opacity=".84"/>
          <polygon points="43 22 60 15 77 22 77 53 60 59 43 53" fill="currentColor" opacity=".92"/>
          <path d="M60 15V4M60 7h15M72 4v6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
        </g>
        <g data-build-part="finish">
          <g data-building-emblem="briefing">
            <rect x="47" y="27" width="27" height="24" rx="1.5" fill="#101619" fill-opacity=".76" stroke="currentColor" stroke-width="1.2"/>
            <path d="M52 45V39M58 45V34M64 45V37M70 45V31" stroke="#f6f0df" stroke-opacity=".88" stroke-width="2"/>
            <path d="M51 32h8" stroke="#f6f0df" stroke-opacity=".88" stroke-width="1.6" stroke-linecap="round"/>
          </g>
        </g>`
    }),
    mail: Object.freeze({
      color: '#68c8b6',
      markup: `
        <polygon points="60 51 110 69 60 87 10 69" fill="currentColor" opacity=".13" stroke="currentColor" stroke-opacity=".42"/>
        <polygon points="20 42 60 55 60 78 20 65" fill="currentColor" opacity=".38"/>
        <polygon points="100 42 60 55 60 78 100 65" fill="currentColor" opacity=".62"/>
        <polygon points="60 27 104 41 60 57 16 41" fill="currentColor" opacity=".88"/>
        <path d="M30 38l30 11 30-11M30 38l30-3 30 3" fill="none" stroke="#0d1718" stroke-opacity=".72" stroke-width="2"/>
        <polygon points="74 57 90 52 90 65 74 70" fill="#0d1718" opacity=".58"/>
        <polygon points="30 52 45 57 45 67 30 62" fill="#0d1718" opacity=".42"/>
        <path d="M94 32V16h9M97 18h10v8H97" fill="none" stroke="currentColor" stroke-width="2"/>
        <g data-building-emblem="mail">
          <rect x="43" y="29" width="34" height="21" rx="1.5" fill="#101619" fill-opacity=".74" stroke="currentColor" stroke-width="1.2"/>
          <path d="M46 32l14 10 14-10M46 47l9-8M74 47l-9-8" fill="none" stroke="#f6f0df" stroke-opacity=".9" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
        </g>`
    }),
    calendar: Object.freeze({
      color: '#65bce5',
      markup: `
        <polygon points="60 52 109 70 60 87 11 70" fill="currentColor" opacity=".13" stroke="currentColor" stroke-opacity=".45"/>
        <polygon points="17 48 60 61 60 79 17 66" fill="currentColor" opacity=".38"/>
        <polygon points="103 48 60 61 60 79 103 66" fill="currentColor" opacity=".58"/>
        <polygon points="17 48 60 35 103 48 60 62" fill="currentColor" opacity=".76"/>
        <polygon points="44 21 60 26 60 62 44 57" fill="currentColor" opacity=".9"/>
        <polygon points="76 21 60 26 60 62 76 57" fill="currentColor" opacity=".58"/>
        <polygon points="60 10 79 20 60 28 41 20" fill="currentColor"/>
        <path d="M60 10V3" stroke="currentColor" stroke-width="2"/>
        <g data-building-emblem="calendar">
          <rect x="48" y="29" width="24" height="24" rx="1.5" fill="#101619" fill-opacity=".76" stroke="currentColor" stroke-width="1.2"/>
          <path d="M48 36h24M54 27v6M66 27v6" fill="none" stroke="#f6f0df" stroke-opacity=".9" stroke-width="1.7" stroke-linecap="round"/>
          <path d="M53 40h4v3h-4zM63 40h4v3h-4zM53 46h4v3h-4zM63 46h4v3h-4z" fill="currentColor"/>
        </g>`
    }),
    contacts: Object.freeze({
      color: '#d9a06a',
      markup: `
        <polygon points="60 52 109 70 60 87 11 70" fill="currentColor" opacity=".13" stroke="currentColor" stroke-opacity=".45"/>
        <polygon points="16 46 60 59 60 79 16 66" fill="currentColor" opacity=".38"/>
        <polygon points="104 46 60 59 60 79 104 66" fill="currentColor" opacity=".58"/>
        <polygon points="16 46 38 26 60 34 82 26 104 46 60 60" fill="currentColor" opacity=".82"/>
        <path d="M38 26l22 34 22-34" fill="none" stroke="#101619" stroke-opacity=".5" stroke-width="1.5"/>
        <path d="M24 53v9M33 56v9M96 53v9M87 56v9" stroke="#101619" stroke-opacity=".5" stroke-width="3"/>
        <g data-building-emblem="contacts">
          <path d="M44 22h32c2 0 3 1 3 3v19c0 2-1 3-3 3H64l-7 7v-7H44c-2 0-3-1-3-3V25c0-2 1-3 3-3z" fill="#101619" fill-opacity=".76" stroke="currentColor" stroke-width="1.2"/>
          <circle cx="53" cy="31" r="3.4" fill="#f6f0df" fill-opacity=".9"/><circle cx="67" cy="31" r="3.4" fill="currentColor"/>
          <path d="M47 42c0-8 12-8 12 0M61 42c0-8 12-8 12 0" fill="none" stroke="#f6f0df" stroke-opacity=".9" stroke-width="1.8" stroke-linecap="round"/>
        </g>`
    }),
    research: Object.freeze({
      color: '#9b91e8',
      markup: `
        <g data-build-part="foundation">
          <polygon points="60 54 109 70 60 87 11 70" fill="currentColor" opacity=".13" stroke="currentColor" stroke-opacity=".45"/>
        </g>
        <g data-build-part="walls">
          <polygon points="26 48 60 59 60 79 26 68" fill="currentColor" opacity=".38"/>
          <polygon points="94 48 60 59 60 79 94 68" fill="currentColor" opacity=".58"/>
        </g>
        <g data-build-part="roof">
          <polygon points="26 48 60 37 94 48 60 60" fill="currentColor" opacity=".72"/>
          <path d="M39 39c0-14 10-25 21-25s21 11 21 25z" fill="currentColor" opacity=".9"/>
          <path d="M42 38c3-11 10-18 18-18 9 0 16 7 18 18M60 17v21" fill="none" stroke="#101619" stroke-opacity=".7" stroke-width="1.5"/>
          <path d="M71 22l18-9 4 7-18 10" fill="currentColor"/>
          <circle cx="92" cy="16" r="3" fill="currentColor" opacity=".7"/>
        </g>
        <g data-build-part="finish">
          <g data-building-emblem="research">
            <path d="M57 25v8l-7 13c-2 4 0 7 4 7h12c4 0 6-3 4-7l-7-13v-8" fill="#101619" fill-opacity=".72" stroke="#f6f0df" stroke-opacity=".88" stroke-width="1.6" stroke-linejoin="round"/>
            <path d="M55 25h10M53 44h14" fill="none" stroke="#f6f0df" stroke-opacity=".88" stroke-width="1.7" stroke-linecap="round"/>
            <circle cx="58" cy="48" r="1.4" fill="currentColor"/><circle cx="63" cy="50" r="1.1" fill="currentColor"/>
          </g>
        </g>`
    }),
    recording: Object.freeze({
      color: '#df8051',
      markup: `
        <g data-build-part="foundation"><path fill="#663e37" d="M5 63l55-20 55 20-55 24z"/><path fill="#edb583" d="M5 60l55-20 55 20-55 23z"/></g>
        <g data-build-part="walls">
          <path fill="#ffdca1" d="M17 35h86v28L60 78 17 63z"/><path fill="#c56146" d="M60 49l43-14v28L60 78z"/>
          <path fill="#393341" d="M24 45l12 4v20l-12-4zm17 5l13 5v9l-13-5zm26 5l29-10v13L67 68z"/>
          <path stroke="#f2ac68" stroke-width="2" d="M72 59v3m5-7v7m5-11v9m5-8v5m5-7v4"/>
        </g>
        <g data-build-part="roof"><path fill="#8f4138" d="M13 31h94v6L60 54 13 37z"/><path fill="#e58759" d="M13 31l47-18 47 18-47 18z"/></g>
        <g data-build-part="finish" data-building-emblem="record"><circle cx="60" cy="24" r="21" fill="#272838" stroke="#ffdca1" stroke-width="2"/>
          <circle cx="60" cy="24" r="15" stroke="#726177" stroke-width="2" fill="none"/><circle cx="60" cy="24" r="8" fill="#ffa780"/><circle cx="60" cy="24" r="2" fill="#151c2c"/>
          <path d="M44 22a16 16 0 0 1 11-13M76 26a16 16 0 0 1-11 13" fill="none" stroke="#f6dec3" stroke-width="2"/>
        </g>`
    }),
    studio: Object.freeze({
      color: '#e5966b',
      markup: `
        <polygon points="60 53 109 70 60 87 11 70" fill="currentColor" opacity=".13" stroke="currentColor" stroke-opacity=".45"/>
        <polygon points="20 41 60 55 60 78 20 65" fill="currentColor" opacity=".4"/>
        <polygon points="100 41 60 55 60 78 100 65" fill="currentColor" opacity=".6"/>
        <path d="M17 41l20-16v10l21-16v10l21-15v11l24 16-43 15z" fill="currentColor" opacity=".9"/>
        <path d="M37 25v10M58 19v10M79 14v11" stroke="#101619" stroke-opacity=".58" stroke-width="2"/>
        <polygon points="70 56 91 49 91 65 70 72" fill="#101619" opacity=".55"/>
        <path d="M74 59l13-4M74 64l13-4" stroke="currentColor" stroke-width="1.4" opacity=".7"/>
        <g data-building-emblem="publishing">
          <rect x="44" y="33" width="30" height="22" rx="1.5" fill="#101619" fill-opacity=".74" stroke="currentColor" stroke-width="1.2"/>
          <path d="M50 39h17M50 44h13M50 49h9" stroke="#f6f0df" stroke-opacity=".86" stroke-width="1.6" stroke-linecap="round"/>
          <path d="M63 49l10-10 3 3-10 10-4 1z" fill="currentColor" stroke="#101619" stroke-width="1.1" stroke-linejoin="round"/>
        </g>`
    }),
    depot: Object.freeze({
      color: '#c3b56d',
      markup: `
        <g data-build-part="foundation">
          <polygon data-depot-part="foundation" points="60 54 112 71 60 87 8 71" fill="currentColor" opacity=".13" stroke="currentColor" stroke-opacity=".48"/>
        </g>
        <g data-build-part="walls">
          <g data-depot-part="walls"><polygon points="16 40 59 54 59 78 16 64" fill="currentColor" opacity=".4"/>
          <polygon points="103 40 59 54 59 78 103 64" fill="currentColor" opacity=".58"/>
          <path d="M27 45v20M38 49v20M49 52v20M70 52v20M81 49v20M92 45v20" stroke="#101619" stroke-opacity=".48" stroke-width="2"/></g>
        </g>
        <g data-build-part="roof">
          <g data-depot-part="roof"><polygon points="16 40 59 25 103 40 59 55" fill="currentColor" opacity=".9"/>
          <rect x="47" y="16" width="24" height="10" rx="1" fill="currentColor"/>
          <path d="M51 21h16" stroke="#101619" stroke-width="2"/></g>
        </g>
        <g data-build-part="finish">
          <g data-depot-part="open" data-depot-conveyor="sorting-line">
            <polygon points="55 61 94 48 108 53 68 67" fill="#101619" fill-opacity=".76" stroke="currentColor" stroke-width="1.2"/>
            <path d="M65 61l5 2M76 57l5 2M87 53l5 2M98 50l5 2" stroke="#f6f0df" stroke-opacity=".72" stroke-width="1.4" stroke-linecap="round"/>
            <circle cx="70" cy="68" r="2.2" fill="currentColor"/><circle cx="100" cy="58" r="2.2" fill="currentColor"/>
            <path d="M79 48l9-3 7 3-9 3z" fill="#f6f0df" fill-opacity=".9" stroke="currentColor" stroke-width="1"/>
          </g>
          <g data-depot-part="open" data-building-emblem="folder">
            <path d="M37 31h14l5 5h16v18H37z" fill="#101619" fill-opacity=".78" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>
            <path d="M42 42h25M54 38v11M50 46l4 4 4-4" fill="none" stroke="#f6f0df" stroke-opacity=".9" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>
          </g>
        </g>`
    }),
    // Station-only landmarks, never inferred from a workspace name.
    tower: Object.freeze({
      color: '#9caace',
      markup: `
        <path d="M17 74l38-14 47 12-39 15z" fill="currentColor" opacity=".24"/>
        <path d="M45 38l17 6v37l-20-7z" fill="currentColor" opacity=".7"/>
        <path d="M62 44l14-6 4 35-18 8z" fill="currentColor" opacity=".49"/>
        <path d="M37 28l24-10 24 9v13L62 50l-25-9z" fill="currentColor"/>
        <path d="M42 29l18 7v7l-18-6zm22 7l16-7v8l-16 7z" fill="#26363b"/>
        <path d="M33 28l27-23 29 22-27 10z" fill="currentColor"/>
        <path d="M60 5l2 32 27-10z" fill="#18252e" opacity=".26"/>
        <path d="M49 55l8 3m-9 4l9 3m-10 4l10 3" stroke="#283b40" stroke-width="2"/>`
    }),
    notebook: Object.freeze({
      color: '#91bda2',
      markup: `
        <g data-build-part="foundation">
          <path d="M9 68l47-15 53 14-49 20z" fill="currentColor" opacity=".22"/>
        </g>
        <g data-build-part="walls">
          <path d="M22 43l35 10v26L22 67z" fill="currentColor" opacity=".58"/>
          <path d="M57 53l40-12v24L57 79z" fill="currentColor" opacity=".75"/>
          <path d="M70 56l14-5v17l-14 5z" fill="#1d3030"/>
        </g>
        <g data-build-part="roof">
          <path d="M15 42l23-22 20 17 20-19 27 23-47 17z" fill="currentColor"/>
        </g>
        <g data-build-part="finish">
          <path d="M37 25l21 18 21-20m-50 9l23 18m13-6l14-14" stroke="#203334" stroke-width="2" fill="none"/>
        </g>`
    }),
    // Station-only: the Memory station's low, wide stacks. Deliberately absent
    // from BLUEPRINT_VARIANTS so no workspace building ever takes it.
    archive: Object.freeze({
      color: '#b8a27a',
      markup: `
        <polygon points="60 54 112 71 60 87 8 71" fill="currentColor" opacity=".13" stroke="currentColor" stroke-opacity=".48"/>
        <polygon points="12 44 60 59 60 79 12 64" fill="currentColor" opacity=".4"/>
        <polygon points="108 44 60 59 60 79 108 64" fill="currentColor" opacity=".58"/>
        <polygon points="12 44 60 29 108 44 60 59" fill="currentColor" opacity=".86"/>
        <g data-archive-shelves="stacks">
          <path d="M17 51l38 12M17 56l38 12M17 61l38 12" stroke="#101619" stroke-opacity=".52" stroke-width="1.8"/>
          <path d="M23 48v5M31 51v5M41 54v5M27 54v5M37 57v5M47 60v5" stroke="#101619" stroke-opacity=".32" stroke-width="1.4"/>
        </g>
        <polygon points="72 64 82 61 82 72 72 75" fill="#101619" opacity=".62"/>
        <g data-archive-lantern="door">
          <path d="M77 53.5v3.5" stroke="currentColor" stroke-width="1.4"/>
          <rect x="75" y="57" width="4" height="4" rx="1" fill="#f6f0df" fill-opacity=".9" stroke="currentColor" stroke-width="1"/>
        </g>
        <g data-building-emblem="archive">
          <rect x="47" y="34" width="26" height="18" rx="1.5" fill="#101619" fill-opacity=".76" stroke="currentColor" stroke-width="1.2"/>
          <path d="M52 39h9M52 43h11M52 47h7" stroke="#f6f0df" stroke-opacity=".88" stroke-width="1.6" stroke-linecap="round"/>
          <path d="M65 34v9l2.5-2 2.5 2v-9" fill="currentColor" stroke="#101619" stroke-width="1" stroke-linejoin="round"/>
        </g>`
    }),
    // Station-only: a linked folder. A folder's tab and an open front, so it
    // reads apart from the Memory archive by its outline, not only its hue.
    // Absent from BLUEPRINT_VARIANTS for the same reason as archive.
    folder: Object.freeze({
      color: '#7fb3d9',
      markup: `
        <polygon points="60 58 110 73 60 88 10 73" fill="currentColor" opacity=".13" stroke="currentColor" stroke-opacity=".45"/>
        <polygon points="16 42 60 56 60 80 16 66" fill="currentColor" opacity=".42"/>
        <polygon points="104 42 60 56 60 80 104 66" fill="currentColor" opacity=".6"/>
        <path d="M16 42l13-7 16 4 15-6 44 9-44 14z" fill="currentColor" opacity=".9"/>
        <path d="M29 35l16 4" stroke="#101619" stroke-opacity=".45" stroke-width="1.6"/>
        <g data-building-emblem="folder">
          <path d="M44 61l8-2.4 3.4 2.3 13-3.8v14.4L44 79z" fill="#101619" fill-opacity=".72" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/>
          <path d="M50 70.5l12-3.6" stroke="#f6f0df" stroke-opacity=".88" stroke-width="1.6" stroke-linecap="round"/>
        </g>`
    }),
    github: Object.freeze({
      color: '#8fb3cc',
      markup: `
        <g data-build-part="foundation">
          <polygon points="60 52 108 70 60 87 12 70" fill="currentColor" opacity=".13" stroke="currentColor" stroke-opacity=".45"/>
        </g>
        <g data-build-part="walls">
          <polygon points="25 38 60 51 60 78 25 65" fill="currentColor" opacity=".4"/>
          <polygon points="95 38 60 51 60 78 95 65" fill="currentColor" opacity=".58"/>
        </g>
        <g data-build-part="roof">
          <polygon points="25 38 43 24 77 24 95 38 60 52" fill="currentColor" opacity=".88"/>
          <polygon points="43 24 50 13 70 13 77 24" fill="currentColor"/>
        </g>
        <g data-build-part="finish">
          <path d="M34 47l17 6v12l-17-6zM69 53l17-6v12l-17 6z" fill="#101619" opacity=".54"/>
          <g data-building-emblem="github">
            <rect x="46" y="27" width="28" height="25" rx="2" fill="#101619" fill-opacity=".76" stroke="currentColor" stroke-width="1.3"/>
            <path d="M53 35v11M67 35v3c0 5.5-4.5 9-12 9" fill="none" stroke="#f6f0df" stroke-opacity=".9" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
            <circle cx="53" cy="33" r="2.2" fill="currentColor" stroke="#f6f0df" stroke-width="1.2"/>
            <circle cx="67" cy="33" r="2.2" fill="currentColor" stroke="#f6f0df" stroke-width="1.2"/>
            <circle cx="53" cy="48" r="2.2" fill="currentColor" stroke="#f6f0df" stroke-width="1.2"/>
          </g>
        </g>`
    }),
    travel: Object.freeze({
      color: '#65c6cb',
      markup: `
        <g data-build-part="foundation">
          <polygon points="60 54 109 70 60 87 11 70" fill="currentColor" opacity=".13" stroke="currentColor" stroke-opacity=".45"/>
        </g>
        <g data-build-part="walls">
          <polygon points="22 45 60 57 60 79 22 67" fill="currentColor" opacity=".4"/>
          <polygon points="98 45 60 57 60 79 98 67" fill="currentColor" opacity=".58"/>
        </g>
        <g data-build-part="roof">
          <polygon points="22 45 60 32 98 45 60 58" fill="currentColor" opacity=".84"/>
          <polygon points="46 20 60 14 74 20 74 51 60 56 46 51" fill="currentColor" opacity=".9"/>
          <path d="M60 14V4M60 7l18 6-18 5" fill="none" stroke="currentColor" stroke-width="2"/>
        </g>
        <g data-build-part="finish">
          <g data-building-emblem="flight">
            <circle cx="60" cy="38" r="12" fill="#101619" fill-opacity=".74" stroke="currentColor" stroke-width="1.3"/>
            <path d="M60 27c1.2 0 1.8 1.1 1.8 2.8v5.4l7.8 4.8v2l-7.8-2.1v4.7l3 2.2v1.6L60 47.1l-4.8 1.3v-1.6l3-2.2v-4.7L50.4 42v-2l7.8-4.8v-5.4c0-1.7.6-2.8 1.8-2.8z" fill="#f6f0df" fill-opacity=".9" stroke="currentColor" stroke-width=".7" stroke-linejoin="round"/>
          </g>
        </g>`
    })
  });

  function variantForBlueprint(blueprintID, builtin) {
    if (builtin !== true) return '';
    const normalized = String(blueprintID || '').trim();
    return Object.prototype.hasOwnProperty.call(BLUEPRINT_VARIANTS, normalized)
      ? BLUEPRINT_VARIANTS[normalized]
      : '';
  }

  // Decoration only: a name never selects a blueprint or grants capabilities.
  function journeyVariant(name) {
    return /\b(album|ep|single|music|recording)\b/i.test(name) ? 'recording' : 'neutral';
  }

  // Caller has already verified a Base in the visible tree. A title can
  // choose a facade but cannot identify a provider or grant a route.
  function variantForBase(workspace) {
    if (workspace.navigation_kind === 'music') return 'recording';
    const name = String(workspace.name || '')
      .trim()
      .toLowerCase();
    if (name === 'personal knowledge') return 'library';
    if (name === 'software development') return 'lab';
    return 'house';
  }

  function variantForWorkspace(workspace) {
    if (!workspace) return '';
    if (['documents', 'downloads', 'desktop'].includes(workspace.everyday_folder))
      return workspace.everyday_folder;
    if (workspace.shared_data?.manual_agentless_workspace) {
      const interest = variantForInterest(workspace.shared_data.discovery_interest);
      if (interest) return interest;
      if (journeyVariant(workspace.name) === 'recording') return 'recording';
    }
    const variant = variantForBlueprint(
      workspace.blueprint_id,
      workspace.blueprint_builtin === true
    );
    // Personal HQ is designation-driven on the map. The Personal Ops blueprint
    // may preview HQ architecture in the catalog, but provenance alone cannot
    // promote an ordinary workspace into the reserved singleton landmark.
    if (variant === 'hq' && workspace.designation !== 'personal_hq') return '';
    return variant;
  }

  function svgForVariant(variant, options) {
    const normalized = String(variant || '').trim();
    if (!Object.prototype.hasOwnProperty.call(VARIANTS, normalized)) return '';
    const definition = VARIANTS[normalized];

    const requestedContext = options && options.context;
    const context = ['catalog', 'station', 'chat'].includes(requestedContext)
      ? requestedContext
      : 'map';
    const className =
      context === 'chat'
        ? 'personal-assistant-proposal__art-svg'
        : context === 'catalog'
          ? 'workspace-template-building-art'
          : context === 'station'
            ? 'ws-cmd-map-station-art'
            : 'ws-map-struct ws-map-struct--blueprint';
    // A station is already inside Workspace Command's theme token scope. Its
    // depot art therefore inherits the keeper accent instead of freezing the
    // catalog's curated swatch into both light and dark map themes.
    const stationColor = ['depot', 'archive'].includes(normalized)
      ? 'var(--ws-keeper)'
      : `color-mix(in srgb, ${definition.color} 76%, var(--ws-ink))`;
    const color =
      context === 'chat' ? 'inherit' : context === 'station' ? stationColor : definition.color;

    return `<svg class="${className}" data-building-variant="${normalized}" viewBox="0 0 120 88" width="112" height="92" style="color:${color}" aria-hidden="true" focusable="false">${definition.markup}</svg>`;
  }

  window.OriWorkspaceBuildingArt = Object.freeze({
    variantForBlueprint,
    variantForInterest,
    journeyVariant,
    variantForBase,
    variantForWorkspace,
    svgForVariant
  });
})();
