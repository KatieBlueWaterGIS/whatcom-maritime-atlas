/*
  WHATCOM MARITIME STORYTELLING ATLAS — TIDES OF CHANGE PROTOTYPE
  ----------------------------------------------------------------
  ArcGIS Online remains the source of truth:
  - Web Map item: c4a718cbf6284cb88b0499e7ac55095b
  - Tides of Change point layer: StoryMap_Theme_Locations/FeatureServer/11

  The app intentionally discovers likely title/theme/description/image/StoryMap URL fields
  from the live public layer at runtime. Once the exact schema is confirmed, FIELD_HINTS can
  be tightened to make the mapping deterministic.
*/

const CONFIG = {
  portalUrl: "https://www.arcgis.com",
  webMapId: "c4a718cbf6284cb88b0499e7ac55095b",
  pointLayerUrl: "https://services2.arcgis.com/VmLllxPKgIzlr2id/arcgis/rest/services/StoryMap_Theme_Locations/FeatureServer/11",
  initialZoomPadding: 90,
  fieldHints: {
    title: ["title", "name", "story_name", "location_name", "site_name", "place", "label"],
    theme: ["theme", "story_theme", "category", "topic", "storyline"],
    description: ["description", "summary", "subtitle", "short_description", "blurb", "excerpt", "central_message"],
    storyUrl: ["storymap_url", "story_url", "url", "link", "storymap", "story_link", "web_url"],
    image: ["image", "image_url", "thumbnail", "thumbnail_url", "photo", "photo_url", "media", "media_url"],
    sort: ["sort", "sort_order", "order", "sequence", "rank"]
  }
};

let mapView;
let webMap;
let storyLayer;
let storyLayerView;
let allGraphics = [];
let activeTheme = "all";
let selectedObjectId = null;
let highlightHandle = null;
let selectionEpoch = 0;
let fieldMap = {};
let objectIdField = null;
let initialExtent = null;

const dom = {
  mapStatus: document.getElementById("mapStatus"),
  storyList: document.getElementById("storyList"),
  themeFilter: document.getElementById("themeFilter"),
  resultCount: document.getElementById("resultCount"),
  resetViewButton: document.getElementById("resetViewButton"),
  showAllButton: document.getElementById("showAllButton"),
  panelTitle: document.getElementById("panelTitle"),
  panelSubtitle: document.getElementById("panelSubtitle"),
  menuButton: document.getElementById("menuButton"),
  siteNav: document.getElementById("siteNav"),
  storyCardTemplate: document.getElementById("storyCardTemplate"),
  storyViewer: document.getElementById("storyViewer"),
  storyFrame: document.getElementById("storyFrame"),
  storyFrameLoading: document.getElementById("storyFrameLoading"),
  storyViewerTitle: document.getElementById("storyViewerTitle"),
  storyExternalLink: document.getElementById("storyExternalLink"),
  storyBackButton: document.getElementById("storyBackButton"),
  storyViewerScrim: document.getElementById("storyViewerScrim")
};

function normalize(value) {
  return String(value ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>'"]/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#039;", '"': "&quot;"
  })[char]);
}

function plainText(value) {
  const tmp = document.createElement("div");
  tmp.innerHTML = String(value ?? "");
  return tmp.textContent || tmp.innerText || "";
}

function findField(fields, hints) {
  const normalizedHints = hints.map(normalize);
  const exact = fields.find(f => normalizedHints.includes(normalize(f.name)) || normalizedHints.includes(normalize(f.alias)));
  if (exact) return exact.name;
  const fuzzy = fields.find(f => normalizedHints.some(h => normalize(f.name).includes(h) || normalize(f.alias).includes(h)));
  return fuzzy?.name || null;
}

function detectFieldMap(layer) {
  const fields = layer.fields || [];
  const detected = {};
  for (const [key, hints] of Object.entries(CONFIG.fieldHints)) {
    detected[key] = findField(fields, hints);
  }
  const exact = (...names) => fields.find(f => names.includes(normalize(f.name)) || names.includes(normalize(f.alias)))?.name || null;
  detected.title = exact("location_name", "locationname", "location", "site_name") || detected.title || layer.displayField || null;
  // Story title is separate from the geographic location; support renamed field/alias.
  detected.description = exact("title") || exact("description");
  detected.subtitle = exact("subtitle");
  objectIdField = layer.objectIdField;
  return detected;
}

function extractStoryUrl(attrs) {
  const direct = fieldMap.storyUrl && attrs[fieldMap.storyUrl];
  if (direct && /^https?:\/\//i.test(String(direct))) return String(direct);

  // Fallback: scan every attribute for an ArcGIS StoryMaps-looking URL.
  for (const value of Object.values(attrs)) {
    if (typeof value !== "string") continue;
    const match = value.match(/https?:\/\/[^\s"'<>]+/i);
    if (match && /(storymaps|stories\.arcgis|arcgis\.com\/stories|storymaps\.arcgis)/i.test(match[0])) return match[0];
  }
  return "";
}

function extractImageUrl(attrs) {
  const direct = fieldMap.image && attrs[fieldMap.image];
  if (direct && /^https?:\/\//i.test(String(direct))) return String(direct);
  for (const [key, value] of Object.entries(attrs)) {
    if (typeof value !== "string") continue;
    if (!/(image|photo|thumb|media)/i.test(key)) continue;
    const match = value.match(/https?:\/\/[^\s"'<>]+/i);
    if (match) return match[0];
  }
  return "";
}

function getTitle(graphic) {
  const attrs = graphic.attributes || {};
  return plainText(fieldMap.title ? attrs[fieldMap.title] : "") || `Waterfront story ${attrs[objectIdField] ?? ""}`;
}

function getTheme(graphic) {
  const attrs = graphic.attributes || {};
  const value = fieldMap.theme ? attrs[fieldMap.theme] : "";
  return plainText(value) || "Tides of Change";
}

function getStoryTitle(graphic) {
  return plainText(graphic.attributes?.[fieldMap.description]) || getTitle(graphic);
}
function getDescription(graphic) {
  const attrs = graphic.attributes || {};
  return plainText(fieldMap.subtitle ? attrs[fieldMap.subtitle] : "");
}

function themeKey(value) {
  return normalize(value || "uncategorized");
}

function uniqueThemes(graphics) {
  const values = new Map();
  graphics.forEach(g => {
    const label = getTheme(g);
    const key = themeKey(label);
    if (!values.has(key)) values.set(key, label);
  });
  return [...values.entries()].sort((a,b) => a[1].localeCompare(b[1]));
}

function filteredGraphics() {
  if (activeTheme === "all") return allGraphics;
  return allGraphics.filter(g => themeKey(getTheme(g)) === activeTheme);
}

function sortGraphics(graphics) {
  return [...graphics].sort((a,b) => {
    if (fieldMap.sort) {
      const av = Number(a.attributes?.[fieldMap.sort]);
      const bv = Number(b.attributes?.[fieldMap.sort]);
      if (Number.isFinite(av) && Number.isFinite(bv) && av !== bv) return av - bv;
    }
    return getTitle(a).localeCompare(getTitle(b));
  });
}

function themeType(label) {
  const l = String(label || "").toLowerCase();
  if (l.includes("fish") || l.includes("cann")) return "fishing";
  if (l.includes("lumber") || l.includes("timber")) return "lumber";
  if (l.includes("boat")) return "boatbuilding";
  if (l.includes("orca") || l.includes("environment")) return "orca";
  return "other";
}
function themeColor(label){
  return {fishing:"#0B5F68",lumber:"#5B7630",boatbuilding:"#E36729",orca:"#012840",other:"#60717A"}[themeType(label)] || "#60717A";
}

function iconSvg(type, circle = false) {
  const stroke = circle ? '#fff' : 'currentColor';
  const common = `fill="none" stroke="${stroke}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"`;
  let art = '';

  // Fishing & Canning — small working fishing boat, matching the sign concept.
  if(type === 'fishing') {
    art = `<path ${common} d="M11 39h42l-5 8c-2 4-7 6-13 6H24c-6 0-10-2-12-6z"/>
      <path ${common} d="M20 39V28h18l7 11M25 28v-8h10v8M29 20v-7M29 14h8l5 5"/>
      <path ${common} d="M13 55c6 3 12 3 18 0 6 3 12 3 19 0"/>`;
  }
  // Lumber — three conifers like the sign.
  else if(type === 'lumber') {
    art = `<path d="M17 14 9 28h5L7 40h8v11h4V40h8l-7-12h5z" fill="${stroke}"/>
      <path d="M33 8 24 25h6l-8 15h9v14h4V40h9l-8-15h6z" fill="${stroke}"/>
      <path d="M49 16 42 29h5l-6 11h7v11h4V40h7l-7-11h5z" fill="${stroke}"/>`;
  }
  // Boatbuilding — sailboat matching the sign-post icon.
  else if(type === 'boatbuilding') {
    art = `<path ${common} d="M31 10v32"/>
      <path d="M29 13 15 37h14z" fill="${stroke}"/>
      <path d="M34 17 47 37H34z" fill="${stroke}"/>
      <path ${common} d="M12 42h40l-5 8H19zM15 54c6 3 12 3 17 0 6 3 12 3 17 0"/>`;
  }
  // Environmental — simplified approved orca badge artwork, using the shared circle.
  else if(type === 'orca') {
    art = `<path fill="${stroke}" d="M12 43C13 32 22 24 30 20C33 17 31 12 28 8C35 8 39 12 42 19C52 21 59 27 59 34C59 38 55 36 51 34C47 32 43 34 40 37C37 44 31 49 28 48C26 47 29 41 32 38C25 38 23 33 19 35C15 37 13 42 12 45C17 46 20 51 19 55C15 51 10 51 8 48C5 50 2 50 1 51C1 46 6 43 12 43Z"/>
      <path fill="#012840" d="M44 27C47 24 52 26 53 29C50 31 45 31 43 29Z"/>
      <path fill="#012840" d="M15 42C20 34 24 35 31 38C25 39 20 40 15 42Z"/>
      <path fill="${stroke}" d="M42 38C48 34 53 39 58 37C55 42 47 42 42 41Z"/>`;
  }
  else art = `<path ${common} d="M32 11v42M11 32h42M18 18l28 28M46 18 18 46"/>`;
  return `<svg viewBox="0 0 64 64" aria-hidden="true">${art}</svg>`;
}
function themeIconMarkup(label) { return iconSvg(themeType(label), false); }
function themeMarkerUrl(label) {
  const color = themeColor(label);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><circle cx="20" cy="20" r="16" fill="${color}" stroke="#fffaf1" stroke-width="4"/><circle cx="20" cy="20" r="4.5" fill="#fffaf1"/></svg>`;
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

async function applyTidesRenderer() {
  if (!storyLayer || !fieldMap.theme || storyLayer.geometryType !== 'point') return;
  const [UniqueValueRenderer, PictureMarkerSymbol] = await new Promise((resolve,reject) => require(['esri/renderers/UniqueValueRenderer','esri/symbols/PictureMarkerSymbol'], (...modules)=>resolve(modules),reject));
  const values = [...new Map(allGraphics.map(g => [String(g.attributes?.[fieldMap.theme] ?? ''), getTheme(g)])).entries()].filter(([v])=>v);
  storyLayer.renderer = new UniqueValueRenderer({field:fieldMap.theme,defaultSymbol:new PictureMarkerSymbol({url:themeMarkerUrl('other'),width:'30px',height:'30px'}),uniqueValueInfos:values.map(([value,label])=>({value,label,symbol:new PictureMarkerSymbol({url:themeMarkerUrl(label),width:'32px',height:'32px'})}))});
}
function buildThemeFilters() {
  dom.themeFilter.querySelectorAll(".theme-chip:not([data-theme='all'])").forEach(el => el.remove());
  uniqueThemes(allGraphics).forEach(([key, label]) => {
    const button = document.createElement("button");
    button.className = "theme-chip";
    button.type = "button";
    button.dataset.theme = key;
    button.dataset.themeType = themeType(label);
    button.style.setProperty('--theme-color', themeColor(label));
    button.innerHTML = `<span class="theme-symbol">${themeIconMarkup(label)}</span><span><strong>${escapeHtml(label)}</strong><small>Explore this storyline</small></span>`;
    dom.themeFilter.appendChild(button);
  });
}


const storyThumbnailCache = new Map();
function storyMapItemId(url) {
  const match = String(url || '').match(/(?:storymaps\.arcgis\.com\/stories\/|arcgis\.com\/apps\/storymaps\/stories\/)([a-f0-9]{32})/i);
  return match ? match[1] : '';
}
async function storyMapThumbnail(url) {
  const itemId = storyMapItemId(url);
  if (!itemId) return '';
  if (storyThumbnailCache.has(itemId)) return storyThumbnailCache.get(itemId);
  try {
    const response = await fetch(`https://www.arcgis.com/sharing/rest/content/items/${itemId}?f=json`);
    const item = await response.json();
    const thumb = item && item.thumbnail;
    const thumbUrl = thumb ? `https://www.arcgis.com/sharing/rest/content/items/${itemId}/info/${encodeURIComponent(thumb)}` : '';
    storyThumbnailCache.set(itemId, thumbUrl);
    return thumbUrl;
  } catch(e) { storyThumbnailCache.set(itemId,''); return ''; }
}
async function applyStoryCardImage(node, graphic) {
  const attrs = graphic.attributes || {};
  const direct = extractImageUrl(attrs);
  if (direct) {
    node.querySelector('.story-thumb').style.backgroundImage = `url("${direct.replace(/"/g,'%22')}")`;
    return;
  }
  const storyUrl = extractStoryUrl(attrs);
  if (!storyUrl) return;
  const thumbnail = await storyMapThumbnail(storyUrl);
  if (thumbnail && node.isConnected) node.querySelector('.story-thumb').style.backgroundImage = `url("${thumbnail.replace(/"/g,'%22')}")`;
}

function renderStories() {
  const graphics = sortGraphics(filteredGraphics());
  dom.storyList.innerHTML = "";
  dom.resultCount.textContent = `${graphics.length} ${graphics.length === 1 ? "story" : "stories"} to explore`;

  if (!graphics.length) {
    dom.storyList.innerHTML = `<div style="padding:28px;color:#627077;line-height:1.6">No stories are currently assigned to this theme.</div>`;
    return;
  }

  graphics.forEach((graphic, index) => {
    const node = dom.storyCardTemplate.content.firstElementChild.cloneNode(true);
    const oid = graphic.attributes?.[objectIdField];
    node.dataset.oid = oid;
    const cardTheme = getTheme(graphic);
    node.dataset.themeType = themeType(cardTheme);
    node.style.setProperty('--theme-color', themeColor(cardTheme));
    if (String(oid) === String(selectedObjectId)) node.classList.add("selected");

    node.querySelector(".theme-pill").textContent = `${cardTheme} · ${getTitle(graphic)}`;
    node.querySelector(".story-number").textContent = String(index + 1).padStart(2, "0");
    node.querySelector("h4").textContent = getStoryTitle(graphic);
    const subtitle = node.querySelector(".story-description");
    subtitle.textContent = getDescription(graphic);
    subtitle.hidden = !subtitle.textContent;
    Object.assign(subtitle.style, {whiteSpace:"normal", overflow:"visible", display:subtitle.hidden ? "none" : "block", webkitLineClamp:"unset"});
    for (const el of [node.querySelector("h4"), node.querySelector(".theme-pill")]) Object.assign(el.style,{whiteSpace:"normal",overflow:"visible",overflowWrap:"anywhere"});
    applyStoryCardImage(node, graphic);

    const storyUrl = extractStoryUrl(graphic.attributes || {});
    const mainButton = node.querySelector(".story-card-main");
    if (storyUrl) {
      mainButton.addEventListener("click", async () => {
        await selectGraphic(graphic, true);
        if (String(selectedObjectId) === String(oid)) openStoryViewer(graphic);
      });
    } else {
      const label = node.querySelector(".inline-open-label");
      if (label) label.textContent = "Story link coming soon";
      mainButton.addEventListener("click", () => selectGraphic(graphic, true));
    }
    dom.storyList.appendChild(node);
  });
}

function openStoryViewer(graphic) {
  const url = extractStoryUrl(graphic.attributes || {});
  if (!url || !dom.storyViewer || !dom.storyFrame) return;
  dom.storyViewerTitle.textContent = getStoryTitle(graphic);
  const theme = getTheme(graphic);
  const themeLabel = document.getElementById("storyViewerTheme");
  const themeIcon = document.getElementById("storyViewerThemeIcon");
  if (themeLabel) themeLabel.textContent = theme;
  if (themeIcon) {
    themeIcon.innerHTML = themeIconMarkup(theme);
    themeIcon.style.backgroundColor = themeColor(theme);
  }
  dom.storyExternalLink.href = url;
  dom.storyFrameLoading?.classList.remove("hidden");
  dom.storyFrame.src = url;
  dom.storyViewer.classList.add("open");
  dom.storyViewer.setAttribute("aria-hidden", "false");
  document.body.classList.add("story-open");
}

function clearSelection() {
  selectionEpoch++;
  highlightHandle?.remove();
  highlightHandle = null;
  selectedObjectId = null;
  dom.storyList.querySelectorAll(".selected").forEach(card => card.classList.remove("selected"));
}

function closeStoryViewer() {
  clearSelection();
  if (!dom.storyViewer) return;
  dom.storyViewer.classList.remove("open");
  dom.storyViewer.setAttribute("aria-hidden", "true");
  document.body.classList.remove("story-open");
  // Delay unloading slightly so the slide-out animation is smooth.
  setTimeout(() => { if (!dom.storyViewer.classList.contains("open")) dom.storyFrame.src = "about:blank"; }, 300);
}

async function selectGraphic(graphic, navigate = true) {
  clearSelection();
  const epoch = selectionEpoch;
  selectedObjectId = graphic.attributes?.[objectIdField];
  renderStories();

  if (!mapView) return;
  try {
    mapView.popup.close();
    if (navigate && graphic.geometry) {
      await mapView.goTo({ target: graphic.geometry, zoom: Math.max(mapView.zoom || 13, 15) }, { duration: 650 });
    }
    if (epoch === selectionEpoch && storyLayerView && selectedObjectId != null) {
      highlightHandle = storyLayerView.highlight([selectedObjectId]);
    }
  } catch (e) {
    console.warn("Unable to navigate to selected feature", e);
  }
}

async function applyTheme(theme) {
  activeTheme = theme;
  clearSelection();
  document.querySelectorAll(".theme-chip").forEach(btn => btn.classList.toggle("active", btn.dataset.theme === theme));

  const graphics = filteredGraphics();
  renderStories();

  const selectedButton = document.querySelector(`.theme-chip[data-theme="${CSS.escape(theme)}"]`);
  const label = selectedButton?.querySelector("strong")?.textContent || "All";
  dom.panelTitle.textContent = theme === "all" ? "Explore the waterfront" : label;
  dom.panelSubtitle.textContent = "Select a story to discover the history behind each place.";

  // Use the layer definition expression so the map itself deterministically hides other themes.
  if (storyLayer && fieldMap.theme) {
    if (theme === "all") storyLayer.definitionExpression = null;
    else {
      const values = [...new Set(allGraphics.filter(g => themeKey(getTheme(g)) === theme).map(g => g.attributes[fieldMap.theme]))];
      const field = storyLayer.fields.find(f => f.name === fieldMap.theme);
      if (field && field.type === "string" && values.length) {
        const escaped = values.map(v => `'${String(v).replace(/'/g, "''")}'`).join(",");
        storyLayer.definitionExpression = `${fieldMap.theme} IN (${escaped})`;
      } else storyLayer.definitionExpression = graphics.length ? `${objectIdField} IN (${graphics.map(g=>Number(g.attributes[objectIdField])).filter(Number.isFinite).join(",")})` : "1=0";
    }
  }

  if (mapView && graphics.length) {
    try {
      const result = await storyLayer.queryExtent({ objectIds: graphics.map(g => g.attributes[objectIdField]).filter(v => v != null) });
      if (result.extent) await mapView.goTo(result.extent.expand(1.45), { duration: 650 });
    } catch (e) { console.warn(e); }
  }
}

async function initArcGIS() {
  require([
    "esri/WebMap",
    "esri/views/MapView",
    "esri/layers/FeatureLayer",
    "esri/widgets/Home",
    "esri/widgets/Locate"
  ], async (WebMap, MapView, FeatureLayer, Home, Locate) => {
    try {
      webMap = new WebMap({ portalItem: { id: CONFIG.webMapId, portal: { url: CONFIG.portalUrl } } });
      mapView = new MapView({
        container: "viewDiv",
        map: webMap,
        popup: { dockEnabled: false },
        constraints: { snapToZoom: false }
      });

      await mapView.when();
      initialExtent = mapView.extent?.clone();

      mapView.ui.move("zoom", "bottom-right");
      mapView.ui.add(new Home({ view: mapView }), "bottom-right");
      mapView.ui.add(new Locate({ view: mapView }), "bottom-right");

      await webMap.loadAll();

      // Suppress original operational story layers and render one dedicated live layer.
      const serviceRoot = CONFIG.pointLayerUrl.replace(/\/\d+\/?$/, "").toLowerCase();
      for (const layer of webMap.allLayers.toArray()) {
        const url = String(layer.url || "").replace(/\/$/, "").toLowerCase();
        if (url === serviceRoot || url.startsWith(serviceRoot + "/")) {
          layer.visible = false;
          if ("labelsVisible" in layer) layer.labelsVisible = false;
          if ("popupEnabled" in layer) layer.popupEnabled = false;
        }
      }
      storyLayer = new FeatureLayer({url:CONFIG.pointLayerUrl,outFields:["*"],popupEnabled:false,labelsVisible:false,visible:false});
      webMap.add(storyLayer);

      await storyLayer.load();
      fieldMap = detectFieldMap(storyLayer);
      storyLayer.outFields = ["*"];

      const result = await storyLayer.queryFeatures({
        where: "1=1",
        outFields: ["*"],
        returnGeometry: true,
        orderByFields: fieldMap.sort ? [fieldMap.sort] : undefined
      });
      allGraphics = result.features || [];
      await applyTidesRenderer();
      storyLayer.visible = true;
      storyLayerView = await mapView.whenLayerView(storyLayer);

      buildThemeFilters();
      renderStories();

      console.info(`Loaded ${allGraphics.length} Tides of Change locations`);
      dom.mapStatus.hidden = true;

      mapView.on("click", async event => {
        const response = await mapView.hitTest(event, { include: storyLayer });
        const hit = response.results.find(r => r.graphic?.layer === storyLayer);
        if (hit?.graphic) {
          const oid = hit.graphic.attributes?.[objectIdField];
          const fullGraphic = allGraphics.find(g => String(g.attributes?.[objectIdField]) === String(oid)) || hit.graphic;
          await selectGraphic(fullGraphic, false);
          const card = dom.storyList.querySelector(`[data-oid="${CSS.escape(String(oid))}"]`);
          card?.scrollIntoView({ behavior:"smooth", block:"nearest" });
          if (String(selectedObjectId) === String(oid) && extractStoryUrl(fullGraphic.attributes || {})) openStoryViewer(fullGraphic);
        }
      });

      console.info("Detected Tides of Change fields:", fieldMap);
    } catch (error) {
      console.error(error);
      dom.mapStatus.hidden = false;
      dom.mapStatus.textContent = "Stories could not load. Check your connection and refresh the page.";
      dom.mapStatus.classList.add("error");
      dom.resultCount.hidden = true;
      dom.storyList.innerHTML = `<div style="padding:28px;color:#627077;line-height:1.65"><strong style="color:#0c2d3d">Custom Atlas shell is running.</strong><br><br>The live Web Map and point layer are loaded at runtime from ArcGIS Online. This workspace cannot test those endpoints directly, so the first browser test will also confirm the live schema mapping.</div>`;
    }
  });
}

dom.themeFilter.addEventListener("click", event => {
  const button = event.target.closest(".theme-chip");
  if (button) applyTheme(button.dataset.theme);
});

dom.resetViewButton.addEventListener("click", () => {
  clearSelection();
  if (mapView && initialExtent) mapView.goTo(initialExtent, { duration:650 });
});

if (dom.showAllButton) dom.showAllButton.addEventListener("click", () => {
  applyTheme("all");
  document.getElementById("atlasExplorer").scrollIntoView({ behavior:"smooth" });
});


if (dom.storyBackButton) dom.storyBackButton.addEventListener("click", closeStoryViewer);
if (dom.storyViewerScrim) dom.storyViewerScrim.addEventListener("click", closeStoryViewer);
if (dom.storyFrame) dom.storyFrame.addEventListener("load", () => dom.storyFrameLoading?.classList.add("hidden"));
document.addEventListener("keydown", event => { if (event.key === "Escape") closeStoryViewer(); });

if (dom.menuButton) {
  dom.menuButton.addEventListener("click", () => {
    const open = document.body.classList.toggle("nav-open");
    dom.menuButton.setAttribute("aria-expanded", String(open));
  });
}

if (dom.siteNav) {
  dom.siteNav.addEventListener("click", () => {
    document.body.classList.remove("nav-open");
    if (dom.menuButton) dom.menuButton.setAttribute("aria-expanded", "false");
  });
}

initArcGIS();
