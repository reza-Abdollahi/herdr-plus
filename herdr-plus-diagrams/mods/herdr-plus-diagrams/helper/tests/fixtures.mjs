// One minimal fixture per advertised type. render.test.mjs renders all of them.
export const FIXTURES = {
  flowchart: `flowchart TD
  A["Read session"] --> B{"Complete answer?"}
  B -- yes --> C["Generate diagram"]
  B -- no --> D["Ask to paste"]
  classDef proposed stroke-dasharray: 5 5
  class D proposed`,
  sequence: `sequenceDiagram
  participant U as User
  participant M as Mod
  U->>M: Focus agent
  M-->>U: Diagram`,
  state: `stateDiagram-v2
  [*] --> Waiting
  Waiting --> Generating: answer done
  Generating --> Ready
  Ready --> [*]`,
  class: `classDiagram
  class View {
    +render()
  }
  View <|-- Diagrams`,
  er: `erDiagram
  SESSION ||--o{ MESSAGE : has
  MESSAGE ||--o{ PART : contains`,
  journey: `journey
  title Open panel
  section Use
    Focus agent: 4: User
    Read diagram: 5: User`,
  gantt: `gantt
  dateFormat YYYY-MM-DD
  section Work
  Plan :a1, 2026-11-25, 1d
  Build :after a1, 2d`,
  pie: `pie title Files
  "Read" : 3
  "Changed" : 2`,
  quadrant: `quadrantChart
  x-axis Low effort --> High effort
  y-axis Low value --> High value
  Cache: [0.2, 0.8]
  Rewrite: [0.9, 0.3]`,
  requirement: `requirementDiagram
  requirement panel {
    id: 1
    text: Show diagram
    risk: low
    verifymethod: test
  }
  element mod {
    type: module
  }
  mod - satisfies -> panel`,
  gitgraph: `gitGraph
  commit
  branch feature
  commit
  checkout main
  merge feature`,
  c4: `C4Context
  Person(user, "User")
  System(herdr, "Herdr")
  Rel(user, herdr, "Uses")`,
  mindmap: `mindmap
  root((Plan))
    Research
    Build
      Test`,
  timeline: `timeline
  title Run
  Morning : Research
  Afternoon : Build`,
  sankey: `sankey-beta
Input,Answer,10
Input,Context,4`,
  xychart: `xychart-beta
  title "Tests"
  x-axis [mon, tue]
  y-axis "Count" 0 --> 10
  bar [3, 7]`,
  block: `block-beta
  columns 2
  a["Extractor"] b["Renderer"]`,
  packet: `packet-beta
  0-15: "Source port"
  16-31: "Destination port"`,
  kanban: `kanban
  todo[To do]
    t1[Write tests]
  done[Done]
    t2[Plan]`,
  architecture: `architecture-beta
  group app(server)[App]
  service mod(server)[Mod] in app
  service helper(disk)[Helper] in app
  mod:R --> L:helper`,
  radar: `radar-beta
  axis a["Speed"], b["Cost"], c["Safety"]
  curve x["Option A"]{4, 2, 5}
  max 5`,
  treemap: `treemap-beta
"src"
  "main.js": 10
  "model.js": 4`,
  treeview: `treeView-beta
  "agent-diagrams"
    "main.js"
    "helper"
      "diagram.mjs"`,
  venn: `venn-beta
  set A["Read"]
  set B["Changed"]
  union A,B["Both"]`,
  ishikawa: `ishikawa-beta
  Render fails
    Input
      Bad syntax
    Browser
      Missing`,
};
