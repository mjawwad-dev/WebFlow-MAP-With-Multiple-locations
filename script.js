// =============================================================
//  CONFIG â€” only the Worker URL lives here
//  API token + collection IDs are stored as Cloudflare Worker env variables
// =============================================================
const WEBFLOW_CONFIG = {
  proxyUrl: "https://for-urc.mjawwad56.workers.dev",

  // Webflow CMS field slugs â€” update if you rename fields in Webflow
  fields: {
    name:        "name",
    slug:        "slug",
    address:     "address",
    city:        "city",
    state:       "state",
    postalCode:  "postal-code",
    latitude:    "latitude",
    longitude:   "longitude",
    phone:       "phone",
    website:     "website-3",
    specialTag:  "special-tag",
    specialName: "name",
  },
};
// =============================================================

const locations   = [];
let allSpecials   = [];
let selectedSpecials  = [];
let sortByRankActive  = false;
let map;
let markersLayer;
let mapReady = false;
const SPECIALS_PAGE_SIZE = 50;
let specialMatches  = [];
let specialDisplayed = 0;

let userLocation          = null;
let geocodedSearchLocation = null;
let geocodeDebounceTimer  = null;

// â”€â”€ Directions state â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
let routePolyline        = null;
let directionsDestination = null;

// â”€â”€ Init â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function initApp() {
  bindFilterEvents();
  try {
    setupMap();
    mapReady = true;
  } catch (error) {
    console.warn("Leaflet map did not initialize:", error);
  }
  loadData();
}

function setupMap() {
  if (typeof L === "undefined") {
    console.error("Leaflet library not loaded");
    return;
  }
  map = L.map("cf-map", { zoomControl: true });
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: 'Map data Â© <a href="https://openstreetmap.org">OpenStreetMap</a> contributors',
    maxZoom: 19,
  }).addTo(map);
  markersLayer = L.layerGroup().addTo(map);
  map.setView([37.7749, -122.4194], 6);
}

// â”€â”€ Webflow API â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

async function fetchAllCmsItems(type) {
  let offset   = 0;
  let allItems = [];

  while (true) {
    const url = `${WEBFLOW_CONFIG.proxyUrl}?type=${type}&offset=${offset}`;
    const res = await fetch(url);

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(`Proxy error ${res.status}: ${err.error || res.statusText}`);
    }

    const json = await res.json();
    allItems = allItems.concat(json.items ?? []);

    const { total } = json.pagination ?? {};
    if (!total || allItems.length >= total) break;
    offset += 100;
  }

  return allItems;
}

async function loadData() {
  showLoadingState(true);

  try {
    const f = WEBFLOW_CONFIG.fields;

    // 1. Fetch Specials collection â†’ build the master dropdown list
    const specialItems = await fetchAllCmsItems("specials");
    allSpecials = specialItems
      .map((item) => item.fieldData[f.specialName] ?? "")
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));

    // 2. Fetch all colleges
    const collegeItems = await fetchAllCmsItems("colleges");

    collegeItems.forEach((item) => {
      const d = item.fieldData;

      // special-tag is a plain text field â€” semicolon-separated program names
      const rawTag = d[f.specialTag] ?? "";
      const specials = rawTag
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean);

      locations.push({
        title:      (d[f.name]    ?? "").trim(),
        slug:       (d[f.slug]    ?? item.id).trim(),
        address:    (d[f.address] ?? "").trim(),
        city:       (d[f.city]    ?? "").trim(),
        state:      (d[f.state]   ?? "").trim(),
        postalCode: String(d[f.postalCode] ?? "").trim(),
        phone:      (d[f.phone]   ?? "").trim(),
        website:    (d[f.website] ?? "").trim(),
        latitude:   d[f.latitude]  != null ? parseFloat(d[f.latitude])  : null,
        longitude:  d[f.longitude] != null ? parseFloat(d[f.longitude]) : null,
        specials,
      });
    });

    populateCityFilter();
    updateSpecialOptions();
    applyFilters();
  } catch (error) {
    showError(error.message);
    console.error(error);
  } finally {
    showLoadingState(false);
  }
}

function showLoadingState(active) {
  const list = document.getElementById("cf-locationsList");
  const existing = document.getElementById("cf-loadingState");

  if (active) {
    if (existing) return;
    const el = document.createElement("div");
    el.id = "cf-loadingState";
    el.className = "cf-loading-state";
    el.innerHTML = `<div class="cf-loading-spinner"></div><span>Loading colleges...</span>`;
    list.appendChild(el);

    for (let i = 0; i < 4; i++) {
      const sk = document.createElement("div");
      sk.className = "cf-location-card cf-skeleton-card";
      sk.innerHTML = `
        <div class="cf-skeleton cf-skeleton-title"></div>
        <div class="cf-skeleton cf-skeleton-line"></div>
        <div class="cf-skeleton cf-skeleton-line cf-skeleton-line--short"></div>`;
      list.appendChild(sk);
    }
  } else {
    list.querySelectorAll("#cf-loadingState, .cf-skeleton-card").forEach((el) => el.remove());
  }
}

function showError(message) {
  const list = document.getElementById("cf-locationsList");
  list.innerHTML = `
    <div class="cf-error-state">
      <p>Failed to load colleges.</p>
      <p class="cf-error-detail">${escapeHtml(message)}</p>
      <button onclick="location.reload()" class="cf-btn-primary" style="border:none;cursor:pointer;padding:10px 20px;border-radius:999px;">Retry</button>
    </div>`;
}

// â”€â”€ Filter events â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function bindFilterEvents() {
  document.getElementById("cf-searchInput").addEventListener("input", (e) => {
    applyFilters();
    debounceGeocode(e.target.value.trim());
  });
  document.getElementById("cf-distanceSelect").addEventListener("change", () => {
    applyFilters();
    updateLocationStatusDisplay();
  });
  document.getElementById("cf-citySelect").addEventListener("change", () => {
    applyFilters();
    updateLocationStatusDisplay();
  });
  document.getElementById("cf-useLocationBtn").addEventListener("click", toggleUserLocation);
  document.getElementById("cf-specialSearchInput").addEventListener("input", updateSpecialOptions);
  document.getElementById("cf-specialSearchInput").addEventListener("focus", () => updateSpecialOptions());
  document.getElementById("cf-specialSearchInput").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      const firstOption = document.getElementById("cf-specialOptionsList").querySelector(".cf-special-option");
      if (firstOption) selectSpecial(firstOption.dataset.value);
    }
  });
  document.getElementById("cf-specialOptionsList").addEventListener("scroll", () => {
    const list = document.getElementById("cf-specialOptionsList");
    if (list.scrollTop + list.clientHeight >= list.scrollHeight - 60) {
      appendSpecialOptions(list);
    }
  });
  document.getElementById("cf-clearFilters").addEventListener("click", clearAllFilters);
  document.getElementById("cf-sortByRank").addEventListener("click", toggleSortByRank);
  document.getElementById("cf-closeDirectionsBtn").addEventListener("click", closeDirections);
  document.getElementById("cf-getDirectionsBtn").addEventListener("click", onGetDirectionsClick);
  document.getElementById("cf-useGpsForDirections").addEventListener("click", useGpsForDirections);

  document.addEventListener("click", (event) => {
    const programShell = document.querySelector(".cf-program-search-shell");
    if (!programShell.contains(event.target)) {
      document.getElementById("cf-specialOptionsList").style.display = "none";
    }

    const btn = event.target.closest(".cf-directions-trigger");
    if (btn) {
      event.preventDefault();
      openDirections(
        parseFloat(btn.dataset.lat),
        parseFloat(btn.dataset.lng),
        btn.dataset.title,
        btn.dataset.address
      );
    }
  });
}

// â”€â”€ City filter â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function populateCityFilter() {
  const citySelect = document.getElementById("cf-citySelect");
  const cities = Array.from(new Set(locations.map((l) => l.city).filter(Boolean))).sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base" })
  );
  citySelect.innerHTML =
    `<option value="">All cities</option>` +
    cities.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("");
}

// â”€â”€ Program filter â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function updateSpecialOptions() {
  const value      = document.getElementById("cf-specialSearchInput").value.trim().toLowerCase();
  const optionsList = document.getElementById("cf-specialOptionsList");

  specialMatches  = allSpecials.filter(
    (s) => !selectedSpecials.includes(s) && s.toLowerCase().includes(value)
  );
  specialDisplayed = 0;
  optionsList.innerHTML = "";

  appendSpecialOptions(optionsList);
  optionsList.style.display = specialMatches.length ? "block" : "none";
}

function appendSpecialOptions(optionsList) {
  const batch = specialMatches.slice(specialDisplayed, specialDisplayed + SPECIALS_PAGE_SIZE);
  if (!batch.length) return;

  const fragment = document.createDocumentFragment();
  batch.forEach((special) => {
    const li = document.createElement("li");
    li.className    = "cf-special-option";
    li.dataset.value = special;
    li.innerHTML = `
      <label>
        <input type="checkbox" aria-hidden="true" tabindex="-1" />
        <span>${escapeHtml(special)}</span>
      </label>`;
    li.addEventListener("click", () => selectSpecial(li.dataset.value));
    fragment.appendChild(li);
  });

  optionsList.appendChild(fragment);
  specialDisplayed += batch.length;
}

function selectSpecial(special) {
  if (!selectedSpecials.includes(special)) selectedSpecials.push(special);
  document.getElementById("cf-specialSearchInput").value = "";
  document.getElementById("cf-specialOptionsList").style.display = "none";
  updateSelectedTags();
  updateSpecialOptions();
  applyFilters();
}

function updateSelectedTags() {
  const container = document.getElementById("cf-selectedSpecialTags");
  container.innerHTML = selectedSpecials
    .map(
      (s) => `
      <span class="cf-selected-tag">
        ${escapeHtml(s)}
        <button type="button" data-value="${escapeHtml(s)}">&times;</button>
      </span>`
    )
    .join("");
  container.querySelectorAll("button").forEach((btn) =>
    btn.addEventListener("click", () => removeSpecial(btn.dataset.value))
  );
}

function removeSpecial(special) {
  selectedSpecials = selectedSpecials.filter((v) => v !== special);
  updateSelectedTags();
  updateSpecialOptions();
  applyFilters();
}

function clearAllFilters() {
  selectedSpecials       = [];
  userLocation           = null;
  geocodedSearchLocation = null;
  clearTimeout(geocodeDebounceTimer);
  document.getElementById("cf-searchInput").value        = "";
  document.getElementById("cf-specialSearchInput").value = "";
  document.getElementById("cf-distanceSelect").selectedIndex = 0;
  document.getElementById("cf-citySelect").selectedIndex     = 0;
  document.getElementById("cf-useLocationBtn").classList.remove("active");
  document.getElementById("cf-locationStatus").textContent = "";
  document.getElementById("cf-locationStatus").className   = "cf-location-status-text";
  updateSelectedTags();
  updateSpecialOptions();
  applyFilters();
}

function toggleSortByRank() {
  sortByRankActive = !sortByRankActive;
  document.getElementById("cf-sortByRank").classList.toggle("active", sortByRankActive);
  applyFilters();
}

// â”€â”€ Core filter logic â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function applyFilters() {
  const searchValue    = document.getElementById("cf-searchInput").value.trim().toLowerCase();
  const selectedCity   = document.getElementById("cf-citySelect").value;
  const selectedDistance = parseFloat(document.getElementById("cf-distanceSelect").value) || null;
  const distanceCenter = selectedDistance ? getDistanceCenterPoint() : null;

  const filtered = locations.filter((location) => {
    if (searchValue) {
      const searchable = [location.title, location.city, location.address, location.specials.join(" ")]
        .join(" ")
        .toLowerCase();
      if (!searchable.includes(searchValue)) return false;
    }

    // City used as distance center when distance is active â€” skip equality check in that case
    if (selectedCity && !selectedDistance &&
        location.city.trim().toLowerCase() !== selectedCity.trim().toLowerCase()) return false;

    if (selectedSpecials.length > 0) {
      if (!selectedSpecials.every((s) => location.specials.includes(s))) return false;
    }

    if (selectedDistance && distanceCenter && location.latitude != null && location.longitude != null) {
      const miles = computeDistanceMiles(distanceCenter.lat, distanceCenter.lng, location.latitude, location.longitude);
      if (miles > selectedDistance) return false;
    }

    return true;
  });

  const sorted = sortByRankActive
    ? filtered.slice().sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" }))
    : filtered;

  renderLocationList(sorted);
  renderMapMarkers(sorted, distanceCenter, selectedDistance);
  updateLocationStatusDisplay();
}

// â”€â”€ Distance helpers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

// Priority: GPS â†’ city dropdown â†’ geocoded search text
function getDistanceCenterPoint() {
  if (userLocation) return userLocation;
  const selectedCity = document.getElementById("cf-citySelect").value;
  if (selectedCity) return getCityCenterCoords(selectedCity);
  if (geocodedSearchLocation) return geocodedSearchLocation;
  return null;
}

// Average lat/lng of all colleges in a city for a reasonable center point
function getCityCenterCoords(cityName) {
  const normalized = cityName.trim().toLowerCase();
  const cols = locations.filter(
    (l) => l.city.trim().toLowerCase() === normalized && l.latitude != null && l.longitude != null
  );
  if (!cols.length) return null;
  return {
    lat: cols.reduce((sum, l) => sum + l.latitude,  0) / cols.length,
    lng: cols.reduce((sum, l) => sum + l.longitude, 0) / cols.length,
  };
}

function toggleUserLocation() {
  if (userLocation) {
    userLocation = null;
    document.getElementById("cf-useLocationBtn").classList.remove("active");
    updateLocationStatusDisplay();
    applyFilters();
    return;
  }

  if (!navigator.geolocation) {
    setLocationStatus("Geolocation not supported by this browser", true);
    return;
  }

  setLocationStatus("Getting your locationâ€¦", false);
  navigator.geolocation.getCurrentPosition(
    (position) => {
      userLocation = { lat: position.coords.latitude, lng: position.coords.longitude };
      document.getElementById("cf-useLocationBtn").classList.add("active");
      applyFilters();
    },
    (error) => {
      const messages = { 1: "Location access denied", 2: "Location unavailable", 3: "Location request timed out" };
      setLocationStatus(messages[error.code] || "Could not get location", true);
    },
    { timeout: 10000 }
  );
}

function debounceGeocode(text) {
  clearTimeout(geocodeDebounceTimer);
  if (!text || text.length < 3) {
    geocodedSearchLocation = null;
    updateLocationStatusDisplay();
    return;
  }
  geocodeDebounceTimer = setTimeout(async () => {
    geocodedSearchLocation = await geocodeLocation(text);
    applyFilters();
  }, 650);
}

async function geocodeLocation(text) {
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(text)}&limit=1&countrycodes=us`;
    const res  = await fetch(url, { headers: { "Accept-Language": "en-US,en" } });
    if (!res.ok) return null;
    const data = await res.json();
    if (data.length > 0) return { lat: parseFloat(data[0].lat), lng: parseFloat(data[0].lon) };
  } catch {
    // silently ignore network errors
  }
  return null;
}

function setLocationStatus(text, isError) {
  const el = document.getElementById("cf-locationStatus");
  el.textContent = text;
  el.className   = isError ? "cf-location-status-text error" : "cf-location-status-text";
}

function updateLocationStatusDisplay() {
  const selectedDistance = parseFloat(document.getElementById("cf-distanceSelect").value) || null;
  if (!selectedDistance) {
    if (!userLocation) setLocationStatus("", false);
    return;
  }
  if (userLocation) { setLocationStatus("Using your GPS location", false); return; }
  const selectedCity = document.getElementById("cf-citySelect").value;
  if (selectedCity)  { setLocationStatus(`Distance from ${selectedCity}`, false); return; }
  if (geocodedSearchLocation) { setLocationStatus("Distance from search location", false); return; }
  setLocationStatus("Select a city, use GPS, or type a location to filter by distance", false);
}

// â”€â”€ Render: card list â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function renderLocationList(filteredLocations) {
  const listContainer = document.getElementById("cf-locationsList");
  const count = filteredLocations.length;
  document.getElementById("cf-resultCount").textContent = `Number of Colleges: ${count}`;

  if (count === 0) {
    listContainer.innerHTML = `<div class="cf-location-card"><p>No locations match the current filters.</p></div>`;
    return;
  }

  listContainer.innerHTML = filteredLocations
    .map((location) => {
      const websiteLink = location.website
        ? `<a class="cf-btn-secondary" href="${escapeHtml(location.website)}" target="_blank" rel="noreferrer">Website</a>`
        : "";
      return `
        <article class="cf-location-card" data-slug="${escapeHtml(location.slug)}" data-lat="${location.latitude}" data-lng="${location.longitude}">
          <div class="cf-location-header">
            <h3>${escapeHtml(location.title)}</h3>
            <span class="cf-badge">PUBLIC</span>
          </div>
          <p class="cf-location-address">
            <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 10c0 7-9 13-9 13S3 17 3 10a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>
            ${escapeHtml(location.address)}
          </p>
          <p class="cf-location-phone">
            <svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07A19.5 19.5 0 0 1 4.69 12a19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 3.6 1.18h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L7.91 8.73a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7a2 2 0 0 1 1.72 2.02z"/></svg>
            ${escapeHtml(location.phone)}
          </p>
          <div class="cf-card-actions">
            <button class="cf-btn-primary cf-directions-trigger"
              data-lat="${location.latitude}"
              data-lng="${location.longitude}"
              data-title="${escapeHtml(location.title)}"
              data-address="${escapeHtml(location.address)}">Directions</button>
            ${websiteLink}
          </div>
        </article>`;
    })
    .join("");

  document.querySelectorAll(".cf-location-card").forEach((card) => {
    card.addEventListener("click", () => {
      centerMapOnLocation(
        parseFloat(card.getAttribute("data-lat")),
        parseFloat(card.getAttribute("data-lng")),
        card.getAttribute("data-slug")
      );
    });
  });
}

// â”€â”€ Render: map markers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function renderMapMarkers(filteredLocations, distanceCenter, distanceMiles) {
  if (!mapReady || !map || !markersLayer) return;

  markersLayer.clearLayers();

  let radiusCircle = null;
  if (distanceCenter && distanceMiles) {
    radiusCircle = L.circle([distanceCenter.lat, distanceCenter.lng], {
      radius:      distanceMiles * 1609.34,
      color:       "#204184",
      fillColor:   "#204184",
      fillOpacity: 0.06,
      weight:      1.5,
      dashArray:   "6 4",
      interactive: false,
    });
    markersLayer.addLayer(radiusCircle);
  }

  const validLocations = filteredLocations.filter(
    (l) => l.latitude != null && l.longitude != null
  );

  validLocations.forEach((location) => {
    const marker = L.marker([location.latitude, location.longitude]);
    marker.locationSlug = location.slug;

    marker.bindTooltip(escapeHtml(location.title), {
      direction: "top",
      offset:    [0, -10],
      className: "cf-map-tooltip",
    });

    const websiteBtn = location.website
      ? `<a class="cf-popup-btn cf-popup-btn--secondary" href="${escapeHtml(location.website)}" target="_blank" rel="noreferrer">Website</a>`
      : "";
    marker.bindPopup(`
      <div class="cf-map-popup">
        <div class="cf-map-popup-title">${escapeHtml(location.title)}</div>
        <p class="cf-map-popup-address">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#204184" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 10c0 7-9 13-9 13S3 17 3 10a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg>
          ${escapeHtml(location.address)}
        </p>
        <p class="cf-map-popup-phone">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#204184" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07A19.5 19.5 0 0 1 4.69 12a19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 3.6 1.18h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L7.91 8.73a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7a2 2 0 0 1 1.72 2.02z"/></svg>
          ${escapeHtml(location.phone)}
        </p>
        <div class="cf-map-popup-actions">
          <button class="cf-popup-btn cf-popup-btn--primary cf-directions-trigger"
            data-lat="${location.latitude}"
            data-lng="${location.longitude}"
            data-title="${escapeHtml(location.title)}"
            data-address="${escapeHtml(location.address)}">Directions</button>
          ${websiteBtn}
        </div>
      </div>`,
      { maxWidth: 300, className: "cf-map-popup-wrapper" }
    );

    marker.on("click", () => highlightLocationCard(location.slug));
    markersLayer.addLayer(marker);
  });

  if (validLocations.length > 0) {
    const group = L.featureGroup(validLocations.map((l) => L.marker([l.latitude, l.longitude])));
    map.fitBounds(group.getBounds().pad(0.15));
  } else if (radiusCircle) {
    map.fitBounds(radiusCircle.getBounds().pad(0.1));
  }
}

function centerMapOnLocation(lat, lng, slug) {
  if (!map) return;
  map.setView([lat, lng], 15);
  highlightLocationCard(slug);
}

function highlightLocationCard(slug) {
  document.querySelectorAll(".cf-location-card").forEach((c) => c.classList.remove("active"));
  const target = document.querySelector(`.cf-location-card[data-slug="${slug}"]`);
  if (target) {
    target.classList.add("active");
    target.scrollIntoView({ behavior: "smooth", block: "center" });
  }
}

// â”€â”€ Utilities â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function computeDistanceMiles(lat1, lon1, lat2, lon2) {
  const toRad = (d) => (d * Math.PI) / 180;
  const R     = 3958.8;
  const dLat  = toRad(lat2 - lat1);
  const dLon  = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g,  "&lt;")
    .replace(/>/g,  "&gt;")
    .replace(/"/g,  "&quot;")
    .replace(/'/g,  "&#39;");
}

// â”€â”€ Directions â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

function openDirections(destLat, destLng, destTitle, destAddress) {
  directionsDestination = { lat: destLat, lng: destLng, title: destTitle, address: destAddress };

  // Switch to directions view
  document.getElementById("cf-locationsHeader").style.display = "none";
  document.getElementById("cf-locationsList").style.display   = "none";
  document.getElementById("cf-directionsPanel").style.display = "flex";
  document.getElementById("cf-directionsDestName").textContent = destTitle;
  document.getElementById("cf-directionsInfo").innerHTML  = "";
  document.getElementById("cf-directionsSteps").innerHTML = "";

  // Auto-use GPS if already available
  if (userLocation) {
    document.getElementById("cf-directionsFromInput").value = "Your current location";
    fetchAndDrawRoute(userLocation.lat, userLocation.lng, destLat, destLng);
  } else {
    // Try to get GPS automatically
    if (navigator.geolocation) {
      document.getElementById("cf-directionsFromInput").value = "Getting your location...";
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          userLocation = { lat: pos.coords.latitude, lng: pos.coords.longitude };
          document.getElementById("cf-directionsFromInput").value = "Your current location";
          document.getElementById("cf-useLocationBtn").classList.add("active");
          fetchAndDrawRoute(userLocation.lat, userLocation.lng, destLat, destLng);
        },
        () => {
          document.getElementById("cf-directionsFromInput").value = "";
          document.getElementById("cf-directionsFromInput").placeholder = "Enter starting location...";
        },
        { timeout: 6000 }
      );
    }
  }
}

function closeDirections() {
  document.getElementById("cf-directionsPanel").style.display = "none";
  document.getElementById("cf-locationsHeader").style.display = "";
  document.getElementById("cf-locationsList").style.display   = "";
  directionsDestination = null;
  clearRouteFromMap();
}

function useGpsForDirections() {
  if (!navigator.geolocation) return;
  document.getElementById("cf-directionsFromInput").value = "Getting your location...";
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      userLocation = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      document.getElementById("cf-directionsFromInput").value = "Your current location";
      document.getElementById("cf-useLocationBtn").classList.add("active");
      if (directionsDestination) {
        fetchAndDrawRoute(userLocation.lat, userLocation.lng,
          directionsDestination.lat, directionsDestination.lng);
      }
    },
    () => { document.getElementById("cf-directionsFromInput").value = ""; },
    { timeout: 8000 }
  );
}

async function onGetDirectionsClick() {
  if (!directionsDestination) return;
  const fromValue = document.getElementById("cf-directionsFromInput").value.trim();

  if (!fromValue || fromValue === "Getting your location...") return;

  if (fromValue === "Your current location" && userLocation) {
    fetchAndDrawRoute(userLocation.lat, userLocation.lng,
      directionsDestination.lat, directionsDestination.lng);
    return;
  }

  // Geocode the typed address
  document.getElementById("cf-directionsSteps").innerHTML =
    '<div class="cf-directions-loading">Searching for location...</div>';
  const geo = await geocodeLocation(fromValue);
  if (!geo) {
    document.getElementById("cf-directionsSteps").innerHTML =
      '<div class="cf-directions-error">Could not find that location. Try a more specific address.</div>';
    return;
  }
  fetchAndDrawRoute(geo.lat, geo.lng, directionsDestination.lat, directionsDestination.lng);
}

async function fetchAndDrawRoute(startLat, startLng, endLat, endLng) {
  document.getElementById("cf-directionsInfo").innerHTML  = "";
  document.getElementById("cf-directionsSteps").innerHTML =
    '<div class="cf-directions-loading">Getting directions...</div>';

  try {
    const url = `https://router.project-osrm.org/route/v1/driving/` +
      `${startLng},${startLat};${endLng},${endLat}` +
      `?overview=full&geometries=geojson&steps=true`;
    const res  = await fetch(url);
    const data = await res.json();

    if (!data.routes?.length) {
      document.getElementById("cf-directionsSteps").innerHTML =
        '<div class="cf-directions-error">No route found between these locations.</div>';
      return;
    }

    const route = data.routes[0];
    drawRouteOnMap(startLat, startLng, route);
    showRouteInstructions(route);
  } catch {
    document.getElementById("cf-directionsSteps").innerHTML =
      '<div class="cf-directions-error">Could not get directions. Please try again.</div>';
  }
}

function drawRouteOnMap(startLat, startLng, route) {
  clearRouteFromMap();
  const coords = route.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
  routePolyline = L.polyline(coords, {
    color:   "#204184",
    weight:  5,
    opacity: 0.85,
  }).addTo(map);

  // Add start marker
  L.circleMarker([startLat, startLng], {
    radius: 7, color: "#204184", fillColor: "#fff",
    fillOpacity: 1, weight: 2,
  }).addTo(map).bindTooltip("Start", { permanent: false });

  map.fitBounds(routePolyline.getBounds().pad(0.15));
}

function clearRouteFromMap() {
  if (routePolyline) { map.removeLayer(routePolyline); routePolyline = null; }
}

function showRouteInstructions(route) {
  const miles    = (route.distance / 1609.34).toFixed(1);
  const mins     = Math.round(route.duration / 60);
  const duration = mins >= 60
    ? `${Math.floor(mins / 60)}h ${mins % 60}m`
    : `${mins} min`;

  document.getElementById("cf-directionsInfo").innerHTML = `
    <div class="cf-directions-summary">
      <span class="cf-directions-distance">${miles} mi</span>
      <span class="cf-directions-duration">${duration}</span>
    </div>`;

  const steps = route.legs[0].steps;
  document.getElementById("cf-directionsSteps").innerHTML = steps
    .map((step) => {
      const dist = step.distance > 1000
        ? `${(step.distance / 1609.34).toFixed(1)} mi`
        : `${Math.round(step.distance * 3.281)} ft`;
      return `
        <div class="cf-direction-step">
          <span class="cf-step-icon">${maneuverIcon(step.maneuver.type, step.maneuver.modifier)}</span>
          <div class="cf-step-text">
            <span class="cf-step-instruction">${formatStep(step)}</span>
            <span class="cf-step-distance">${dist}</span>
          </div>
        </div>`;
    })
    .join("");
}

function maneuverIcon(type, modifier) {
  const svg = (path) =>
    `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#204184" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;

  if (type === "depart")
    return svg('<circle cx="12" cy="12" r="4" fill="#204184" stroke="none"/><circle cx="12" cy="12" r="8"/>');
  if (type === "arrive")
    return svg('<path d="M12 2a7 7 0 0 1 7 7c0 5-7 13-7 13S5 14 5 9a7 7 0 0 1 7-7z"/><circle cx="12" cy="9" r="2.5" fill="#204184" stroke="none"/>');
  if (type === "roundabout" || type === "rotary")
    return svg('<path d="M12 4a8 8 0 1 0 8 8"/><polyline points="16 4 20 4 20 8"/>');
  if (modifier === "uturn")
    return svg('<path d="M9 18V8a3 3 0 0 1 6 0v1"/><polyline points="12 4 9 8 6 4"/>');
  if (modifier === "sharp left" || modifier === "left")
    return svg('<line x1="18" y1="12" x2="5" y2="12"/><polyline points="11 6 5 12 11 18"/>');
  if (modifier === "sharp right" || modifier === "right")
    return svg('<line x1="6" y1="12" x2="19" y2="12"/><polyline points="13 6 19 12 13 18"/>');
  if (modifier === "slight left")
    return svg('<line x1="12" y1="19" x2="8" y2="5"/><polyline points="3 10 8 5 13 10"/>');
  if (modifier === "slight right")
    return svg('<line x1="12" y1="19" x2="16" y2="5"/><polyline points="11 10 16 5 21 10"/>');
  return svg('<line x1="12" y1="19" x2="12" y2="5"/><polyline points="5 12 12 5 19 12"/>');
}

function formatStep(step) {
  const type     = step.maneuver.type;
  const modifier = step.maneuver.modifier ?? "";
  const name     = step.name || "the road";
  if (type === "depart")      return `Head ${modifier} on ${name}`;
  if (type === "arrive")      return "Arrive at destination";
  if (type === "turn")        return `Turn ${modifier} onto ${name}`;
  if (type === "continue")    return `Continue on ${name}`;
  if (type === "merge")       return `Merge onto ${name}`;
  if (type === "on ramp")     return `Take the ramp onto ${name}`;
  if (type === "off ramp")    return `Take the exit onto ${name}`;
  if (type === "fork")        return `Keep ${modifier} onto ${name}`;
  if (type === "roundabout")  return `At the roundabout, take exit ${step.maneuver.exit ?? ""} onto ${name}`;
  if (type === "end of road") return `Turn ${modifier} at the end of ${name}`;
  return `Continue onto ${name}`;
}

window.addEventListener("DOMContentLoaded", initApp);
