import { getBusiness, getMenuSettings, getSession, saveBusiness, saveMenuSettings, setSession } from "../data/storage.js";
import { bootstrapApi, completeBusinessOnboarding, isUsingApi, requireAuth, saveBusinessProfileRemote } from "../auth/auth.js";
import { authorizeUpdateDownload, checkForSystemUpdates } from "../auth/auth.js";
import { pingApi } from "../api/client.js";
import { escapeHtml, safeImageUrl } from "../utils/utils.js";
import { applyLegacyTranslations, getLegacyTranslationCandidates, translate } from "../i18n/i18n.js";
import { applyAppearancePreferences } from "./appearance.js";

export { requireAuth };

const closeApplication = () => {
  const tauriWindow = window.__TAURI__?.window?.getCurrentWindow?.();
  if (tauriWindow) {
    void tauriWindow.close();
  } else {
    window.close();
  }
};

const APP_NAVIGATION = [
  ["dashboard", "Dashboard", "M4 11.2 12 4l8 7.2V20a1 1 0 0 1-1 1h-4.5v-6.2h-5V21H5a1 1 0 0 1-1-1v-8.8z"],
  ["inventory", "Inventory", "m12 3 9 5v8l-9 5-9-5V8zm0 10 9-5m-9 5-9-5m9 5v8"],
  ["orders", "Orders", "M7 3h8l4 4v12a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm7 2v3h3M8 12h8M8 16h8"],
  ["kitchen", "Kitchen", "M4 13h16a8 8 0 0 1-16 0zm2-3a6 6 0 0 1 12 0M12 4v2"],
  ["cashier", "Cash register", "M5 8h14l-1 12H6L5 8zm3 0 1-4h6l1 4M9 12v4m6-4v4"],
  ["delivery", "Deliveries", "M3 7h11v10H3zM14 10h4l3 3v4h-7zM7 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zm11 0a2 2 0 1 0 0-4 2 2 0 0 0 0 4z"],
  ["products", "Products", "M4 4h7v7H4zM13 4h7v4h-7zM4 13h7v7H4zM13 10h7v10h-7z"],
  ["menu", "Menu", "M5 6h14M5 12h14M5 18h9"],
  ["suppliers", "Suppliers", "M3 7h18v13H3zM7 7V4h10v3M7 12h4m2 0h4M7 16h4m2 0h4"],
  ["discounts", "Discounts", "M20 13 13 20 3 10V3h7l10 10zM7 7h.01"],
  ["team", "Team", "M16 11a4 4 0 1 0-3.5-6M8 13a5 5 0 1 0 0-10 5 5 0 0 0 0 10zm-7 8v-2a7 7 0 0 1 14 0v2zm15-7a5 5 0 0 1 5 5v2h-3"],
  ["reports", "Reports", "M4 20V10m5 10V4m5 16v-7m5 7V7"],
  ["fiscal", "Tax documents", "M6 3h8l4 4v14H6zM14 3v5h5M9 13h6m-6 4h6"],
  ["integrations", "Integrations", "M9 7V4m6 3V4M8 7h8v4a4 4 0 0 1-8 0zm4 8v5m-5 0h10"],
  ["backups", "Backups", "M4 7h16v13H4zM3 4h18M9 11h6m-6 4h6"],
];
const APP_NAVIGATION_GROUPS = [
  APP_NAVIGATION.slice(0, 5),
  APP_NAVIGATION.slice(5, 11),
  APP_NAVIGATION.slice(11),
];
const SIDEBAR_SCROLL_STORAGE_KEY = "food-system-sidebar-scroll-top";
const SIDEBAR_CONTAINER_SCROLL_STORAGE_KEY = "food-system-sidebar-container-scroll-top";
let sidebarScrollSaveTimer = 0;

const saveSidebarNavigationScroll = () => {
  const nav = document.querySelector(".menu-sidebar__nav");
  if (!nav) return;
  try {
    window.localStorage.setItem(SIDEBAR_SCROLL_STORAGE_KEY, String(nav.scrollTop));
    window.localStorage.setItem(
      SIDEBAR_CONTAINER_SCROLL_STORAGE_KEY,
      String(document.querySelector(".menu-sidebar")?.scrollTop || 0),
    );
  } catch {
    // The navigation still works if storage is unavailable.
  }
};

const scheduleSidebarNavigationScrollSave = () => {
  window.clearTimeout(sidebarScrollSaveTimer);
  sidebarScrollSaveTimer = window.setTimeout(saveSidebarNavigationScroll, 120);
};

const restoreSidebarNavigationScroll = () => {
  const restore = () => {
    let savedScrollTop = 0;
    let savedContainerScrollTop = 0;
    try {
      savedScrollTop = Number(window.localStorage.getItem(SIDEBAR_SCROLL_STORAGE_KEY) || 0);
      savedContainerScrollTop = Number(window.localStorage.getItem(SIDEBAR_CONTAINER_SCROLL_STORAGE_KEY) || 0);
    } catch {
      return;
    }
    if (!Number.isFinite(savedScrollTop) || !Number.isFinite(savedContainerScrollTop)) return;
    if (savedScrollTop <= 0 && savedContainerScrollTop <= 0) return;

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const nav = document.querySelector(".menu-sidebar__nav");
        const sidebar = document.querySelector(".menu-sidebar");
        if (sidebar && savedContainerScrollTop > 0) sidebar.scrollTop = savedContainerScrollTop;
        if (nav && savedScrollTop > 0) nav.scrollTop = savedScrollTop;
      });
    });
  };

  restore();
  window.addEventListener("pageshow", restore, { once: true });
};

const bindSidebarNavigationScroll = () => {
  const nav = document.querySelector(".menu-sidebar__nav");
  const sidebar = document.querySelector(".menu-sidebar");
  if (nav && nav.dataset.scrollPositionBound !== "true") {
    nav.dataset.scrollPositionBound = "true";
    nav.addEventListener("scroll", scheduleSidebarNavigationScrollSave, { passive: true });
  }
  if (sidebar && sidebar.dataset.scrollPositionBound !== "true") {
    sidebar.dataset.scrollPositionBound = "true";
    sidebar.addEventListener("scroll", scheduleSidebarNavigationScrollSave, { passive: true });
  }

  document.querySelectorAll(".menu-sidebar__nav a").forEach((link) => {
    if (link.dataset.sidebarScrollBound === "true") return;
    link.dataset.sidebarScrollBound = "true";
    link.addEventListener("click", saveSidebarNavigationScroll);
  });
};

const ensureCanonicalSidebarNavigation = (activePage) => {
  const nav = document.querySelector(".menu-sidebar__nav");
  if (!nav) return null;

  const fragment = document.createDocumentFragment();
  APP_NAVIGATION_GROUPS.forEach((group) => {
    const section = document.createElement("div");
    section.className = "menu-sidebar__nav-group";

    group.forEach(([page, label, path]) => {
      const translatedLabel = translate(label);
      const link = document.createElement("a");
      link.href = new URL(`../../pages/app/${page}/index.html`, import.meta.url).href;
      link.setAttribute("aria-label", translatedLabel);
      link.title = translatedLabel;
      if (page === activePage) {
        link.classList.add("active");
        link.setAttribute("aria-current", "page");
      }

      const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      icon.setAttribute("class", "menu-icon");
      icon.setAttribute("viewBox", "0 0 24 24");
      icon.setAttribute("aria-hidden", "true");
      icon.setAttribute("focusable", "false");
      const shape = document.createElementNS("http://www.w3.org/2000/svg", "path");
      shape.setAttribute("d", path);
      shape.setAttribute("fill", "none");
      shape.setAttribute("stroke", "currentColor");
      shape.setAttribute("stroke-width", "1.8");
      shape.setAttribute("stroke-linecap", "round");
      shape.setAttribute("stroke-linejoin", "round");
      icon.append(shape);

      const text = document.createElement("span");
      text.className = "menu-label";
      text.textContent = translatedLabel;
      link.append(icon, text);
      section.append(link);
    });

    fragment.append(section);
  });

  nav.replaceChildren(fragment);
  return nav;
};

const restoreLocalizedOption = (select, storedValue) => {
  if (!select || !storedValue) return;
  const option = Array.from(select.options).find((item) => {
    const label = item.textContent.trim();
    const legacyLabels = [
      ...getLegacyTranslationCandidates(label, "pt"),
      ...getLegacyTranslationCandidates(label, "en"),
    ];
    return item.value === storedValue || label === storedValue || translate(label) === storedValue || legacyLabels.includes(storedValue);
  });
  select.value = option?.value || "";
};

const ensureBusinessOnboarding = () => {
  const session = getSession();
  if (!session?.needsOnboarding) return;

  let backdrop = document.getElementById("businessOnboardingBackdrop");
  let panel = document.getElementById("businessOnboardingPanel");

  if (!backdrop || !panel) {
    backdrop = document.createElement("div");
    backdrop.id = "businessOnboardingBackdrop";
    backdrop.className = "business-onboarding-backdrop";

    panel = document.createElement("aside");
    panel.id = "businessOnboardingPanel";
    panel.className = "business-onboarding-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", translate("Welcome to Food System"));
    panel.innerHTML = `
      <div class="business-onboarding-panel__hero">
        <p class="business-onboarding-panel__eyebrow">First setup</p>
        <h2>Let's set up your business</h2>
        <p>Enter a few details to prepare the system for your business</p>
      </div>
      <form class="business-onboarding-panel__form" data-business-onboarding-form>
        <div class="business-onboarding-panel__grid">
          <label class="field">
            <span>Business name</span>
            <input name="businessName" type="text" autocomplete="organization" placeholder="e.g. Central Pizzeria" required />
          </label>
          <label class="field">
            <span>Business type</span>
            <select name="businessType" required>
              <option value="">Select</option>
              <option value="restaurant">Restaurant</option>
              <option value="snack_bar">Snack bar</option>
              <option value="pizzeria">Pizzeria</option>
              <option value="burger_restaurant">Burger restaurant</option>
              <option value="coffee_shop">Coffee shop</option>
            </select>
          </label>
          <label class="field">
            <span>Service model</span>
            <select name="serviceModel" required>
              <option value="">Select</option>
              <option value="table_service">Table service</option>
              <option value="counter_pickup">Counter and pickup</option>
              <option value="delivery_pickup">Delivery and pickup</option>
              <option value="mixed">Mixed service</option>
            </select>
          </label>
          <label class="field">
            <span>Phone</span>
            <input name="phone" type="tel" autocomplete="tel" inputmode="numeric" maxlength="15" pattern="\\([0-9]{2}\\) [0-9]{4,5}-[0-9]{4}" title="Informe DDD e telefone com 10 ou 11 dígitos" placeholder="(00) 00000-0000" />
          </label>
          <label class="field field-wide">
            <span>City</span>
            <input name="city" type="text" autocomplete="address-level2" placeholder="e.g. Salvador" required />
          </label>
        </div>
        <p class="business-onboarding-panel__feedback" data-business-onboarding-feedback hidden></p>
        <button class="btn btn--primary" type="submit" data-business-onboarding-submit>Save and continue</button>
      </form>
    `;

    document.body.append(backdrop, panel);
  }

  const form = panel.querySelector("[data-business-onboarding-form]");
  const feedback = panel.querySelector("[data-business-onboarding-feedback]");
  const submit = panel.querySelector("[data-business-onboarding-submit]");
  const business = getBusiness();

  if (form && !form.dataset.prefilled) {
    const businessNameInput = form.elements.namedItem("businessName");
    const businessTypeInput = form.elements.namedItem("businessType");
    const serviceModelInput = form.elements.namedItem("serviceModel");
    const phoneInput = form.elements.namedItem("phone");
    const cityInput = form.elements.namedItem("city");

    if (businessNameInput) businessNameInput.value = business.name || session.name || "";
    restoreLocalizedOption(businessTypeInput, business.businessType);
    restoreLocalizedOption(serviceModelInput, business.serviceModel);
    if (phoneInput) phoneInput.value = business.phone || "";
    if (cityInput) cityInput.value = business.city || "";
    form.dataset.prefilled = "true";
  }

  backdrop.hidden = false;
  panel.hidden = false;
  requestAnimationFrame(() => {
    backdrop.classList.add("is-open");
    panel.classList.add("is-open");
  });
  document.body.classList.add("modal-open");

  if (form && form.dataset.bound !== "true") {
    form.dataset.bound = "true";
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (form.dataset.submitting === "true") return;

      const formData = new FormData(form);
      const payload = {
        businessName: String(formData.get("businessName") || "").trim(),
        businessType: String(formData.get("businessType") || "").trim(),
        serviceModel: String(formData.get("serviceModel") || "").trim(),
        phone: String(formData.get("phone") || "").trim(),
        city: String(formData.get("city") || "").trim(),
      };

      form.dataset.submitting = "true";
      submit.disabled = true;
      feedback.hidden = false;
      feedback.className = "business-onboarding-panel__feedback";
      feedback.textContent = translate("Saving");

      try {
        await completeBusinessOnboarding(payload);
        backdrop.classList.remove("is-open");
        panel.classList.remove("is-open");
        document.body.classList.remove("modal-open");
        setTimeout(() => {
          backdrop.hidden = true;
          panel.hidden = true;
        }, 220);
        window.location.reload();
      } catch (error) {
        feedback.className = "business-onboarding-panel__feedback business-onboarding-panel__feedback--error";
        feedback.textContent = translate(error?.message || "Could not save the initial setup");
      } finally {
        submit.disabled = false;
        form.dataset.submitting = "false";
      }
    });
  }
};

const applySidebarInlineState = (collapsed) => {
  const shell = document.querySelector(".menu-shell");
  const brand = document.querySelector(".menu-sidebar__brand");
  const brandRow = document.querySelector(".menu-sidebar__brand-row");
  const nav = document.querySelector(".menu-sidebar__nav");
  const navLinks = nav?.querySelectorAll("a") || [];
  const labels = document.querySelectorAll(".menu-label");
  const profile = document.querySelector(".menu-sidebar__profile");
  const profileLabel = document.querySelector(".menu-sidebar__profile .profile-label");
  const content = document.querySelector(".menu-content");

  if (shell) {
    shell.dataset.sidebarState = collapsed ? "collapsed" : "expanded";
  }

  if (brand) {
    const hideBrand = collapsed;
    brand.style.maxWidth = hideBrand ? "0" : "";
    brand.style.opacity = hideBrand ? "0" : "";
    brand.style.transform = hideBrand ? "translateX(-10px)" : "";
    brand.style.pointerEvents = hideBrand ? "none" : "";
  }

  if (brandRow) {
    const compactBrandRow = collapsed;
    brandRow.style.justifyContent = compactBrandRow ? "center" : "";
    brandRow.style.padding = compactBrandRow ? "0" : "";
    brandRow.style.gap = compactBrandRow ? "0" : "";
  }

  navLinks.forEach((link) => {
    const compactLink = collapsed;
    link.style.justifyContent = compactLink ? "center" : "";
    link.style.padding = compactLink ? "12px 0" : "";
    link.style.gap = compactLink ? "0" : "";
  });

  labels.forEach((label) => {
    const hideLabel = collapsed;
    label.style.maxWidth = hideLabel ? "0" : "";
    label.style.opacity = hideLabel ? "0" : "";
    label.style.transform = hideLabel ? "translateX(-10px)" : "";
    label.style.pointerEvents = hideLabel ? "none" : "";
  });

  if (profile) {
    profile.style.alignSelf = collapsed ? "center" : "";
    profile.style.justifyContent = collapsed ? "center" : "";
  }

  if (profileLabel) {
    profileLabel.style.display = collapsed ? "none" : "";
  }

  if (content) {
    content.style.marginLeft = "0";
  }
};

const setSidebarCollapsedState = (collapsed) => {
  document.body.classList.toggle("menu-sidebar-collapsed", collapsed);
  document.documentElement.classList.toggle("menu-sidebar-collapsed", collapsed);

  const shell = document.querySelector(".menu-shell");
  if (shell) {
    shell.classList.toggle("menu-sidebar-collapsed", collapsed);
  }

  applySidebarInlineState(collapsed);
  const toggle = document.querySelector(".menu-sidebar__toggle");
  if (toggle) {
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.setAttribute("aria-label", translate(collapsed ? "Expand menu" : "Collapse menu"));
    toggle.title = translate(collapsed ? "Expand menu" : "Collapse menu");
  }
  const mobileSidebarOpen = !collapsed && window.matchMedia("(max-width: 767px)").matches;
  document.body.classList.toggle("menu-sidebar-overlay-open", mobileSidebarOpen);
  const sidebarBackdrop = document.querySelector(".menu-sidebar-backdrop");
  if (sidebarBackdrop) {
    sidebarBackdrop.hidden = !mobileSidebarOpen;
    sidebarBackdrop.classList.toggle("is-visible", mobileSidebarOpen);
  }
  document.documentElement.dataset.sidebarReady = "true";
};

const getStoredSidebarCollapsedState = () => {
  try {
    const stored = window.localStorage.getItem("food-system-sidebar-collapsed");
    if (stored === "true") return true;
    if (stored === "false") return false;
  } catch {
    // Fall back to the responsive default when storage is unavailable
  }
  return window.matchMedia("(max-width: 1023px)").matches;
};

const ensureSidebarToggle = () => {
  const brandRow = document.querySelector(".menu-sidebar__brand-row");
  if (!brandRow) return null;
  let toggle = brandRow.querySelector(".menu-sidebar__toggle");
  if (!toggle) {
    toggle = document.createElement("button");
    toggle.className = "menu-sidebar__toggle";
    toggle.type = "button";
    toggle.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 6h16M4 12h16M4 18h16" /></svg>';
    brandRow.prepend(toggle);
  }
  const nav = document.querySelector(".menu-sidebar__nav");
  if (nav) {
    if (!nav.id) nav.id = "menuSidebarNavigation";
    toggle.setAttribute("aria-controls", nav.id);
  }
  return toggle;
};

const ensureSidebarBackdrop = () => {
  let backdrop = document.querySelector(".menu-sidebar-backdrop");
  if (backdrop) return backdrop;
  backdrop = document.createElement("button");
  backdrop.className = "menu-sidebar-backdrop";
  backdrop.type = "button";
  backdrop.tabIndex = -1;
  backdrop.hidden = true;
  backdrop.setAttribute("aria-label", translate("Close menu"));
  document.body.append(backdrop);
  backdrop.addEventListener("click", () => {
    try {
      window.localStorage.setItem("food-system-sidebar-collapsed", "true");
    } catch {
      // Keep the current page usable if storage is unavailable
    }
    setSidebarCollapsedState(true);
    document.querySelector(".menu-sidebar__toggle")?.focus();
  });
  return backdrop;
};

export const initProfileMenu = () => {
  const profile = document.querySelector(".profile");
  if (!profile) return;

  const button = profile.querySelector(".profile-btn");
  if (!button) return;
  if (button.dataset.profileMenuBound === "true") return;

  let session = getSession();
  let business = getBusiness();
  let displayName = session?.name || business.name || "User";
  let clientEmail = session?.email || business.email || "";
  const clientPhone = business.phone || session?.phone || "";
  const safeClientAvatar = safeImageUrl(business.avatar);
  let backdrop = document.getElementById("userEditBackdrop");
  let panel = document.getElementById("userEditPanel");

  if (!backdrop || !panel) {
    backdrop = document.createElement("div");
    backdrop.id = "userEditBackdrop";
    backdrop.className = "user-edit-backdrop";
    backdrop.hidden = true;

    panel = document.createElement("aside");
    panel.id = "userEditPanel";
    panel.className = "user-edit-panel";
    panel.hidden = true;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.tabIndex = -1;
    panel.setAttribute("aria-label", translate("User settings"));
    panel.innerHTML = `
      <div class="user-edit-panel__hero">
        <h2 class="user-edit-panel__hero-title">Profile and app</h2>
        <button type="button" class="user-edit-panel__close" data-user-edit-close aria-label="Close panel">×</button>
      </div>
      <div class="user-edit-panel__body">
        <div class="user-edit-panel__views">
          <section class="user-edit-panel__view is-current" data-profile-view="home">
            <div class="user-edit-panel__actions-stack">
              <button class="user-edit-panel__action user-edit-panel__action--menu" type="button" data-profile-open="settings"><span class="user-edit-panel__action-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0 2c-4.42 0-8 2.24-8 5v1h16v-1c0-2.76-3.58-5-8-5Z"/></svg></span><span><strong>Account settings</strong><small>Update your profile and business details</small></span><span class="user-edit-panel__action-chevron" aria-hidden="true">›</span></button>
              <button class="user-edit-panel__action user-edit-panel__action--menu" type="button" data-profile-open="updates"><span class="user-edit-panel__action-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M20 7v5h-5M4.7 9A7.5 7.5 0 0 1 18 6l2 2M4 17v-5h5m10.3 3A7.5 7.5 0 0 1 6 18l-2-2"/></svg></span><span><strong>Updates</strong><small>Check the installed version</small></span><span class="user-edit-panel__action-chevron" aria-hidden="true">›</span></button>
              <button class="user-edit-panel__action user-edit-panel__action--menu" type="button" data-profile-open="support"><span class="user-edit-panel__action-icon user-edit-panel__action-icon--support" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Zm0-4v.01M9.6 9a2.4 2.4 0 1 1 4.35 1.42c-.95 1.05-1.95 1.26-1.95 2.83"/></svg></span><span><strong>Contact support</strong><small>Send a message to our team</small></span><span class="user-edit-panel__action-chevron" aria-hidden="true">›</span></button>
              <button class="user-edit-panel__action user-edit-panel__action--danger" type="button" data-action="close-app">Close application</button>
            </div>
          </section>
          <section class="user-edit-panel__view verification-panel" data-profile-view="verification" hidden>
            <div class="user-edit-panel__page-head verification-panel__head">
              <div><strong>${translate("System verification")}</strong><span>${translate("verificationSummary")}</span></div>
              <button type="button" class="verification-panel__close" data-verification-close aria-label="Close verification panel">×</button>
            </div>
            <div class="verification-panel__summary" role="status" data-verification-summary>${translate("verificationChecking")}</div>
            <section class="verification-panel__group" aria-labelledby="verificationFrontendTitle">
              <h3 id="verificationFrontendTitle">${translate("Frontend")}</h3>
              <article class="verification-panel__item">
                <span class="verification-panel__status is-pending" role="img" aria-label="${translate("verificationNotVerified")}" data-verification-icon="frontend"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17"/></svg></span>
                <div><strong>${translate("verificationFrontendRuntime")}</strong><p data-verification-detail="frontend">${translate("verificationChecking")}</p></div>
              </article>
            </section>
            <section class="verification-panel__group" aria-labelledby="verificationBackendTitle">
              <h3 id="verificationBackendTitle">${translate("Backend")}</h3>
              <article class="verification-panel__item">
                <span class="verification-panel__status is-pending" role="img" aria-label="${translate("verificationNotVerified")}" data-verification-icon="api"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17"/></svg></span>
                <div><strong>${translate("verificationApiTitle")}</strong><p data-verification-detail="api">${translate("verificationApiChecking")}</p></div>
              </article>
            </section>
            <section class="verification-panel__group" aria-labelledby="verificationSharedTitle">
              <h3 id="verificationSharedTitle">${translate("verificationDeveloperChecks")}</h3>
              <article class="verification-panel__item">
                <span class="verification-panel__status is-pending" role="img" aria-label="${translate("verificationNotRun")}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17"/></svg></span>
                <div><strong>${translate("verificationBackendTestsTitle")}</strong><p>${translate("verificationBackendTestsPending")}</p></div>
              </article>
              <article class="verification-panel__item">
                <span class="verification-panel__status is-pending" role="img" aria-label="${translate("verificationNotRun")}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17"/></svg></span>
                <div><strong>${translate("verificationContractTestsTitle")}</strong><p>${translate("verificationContractTestsPending")}</p></div>
              </article>
            </section>
            <div class="verification-panel__actions"><button type="button" class="user-edit-panel__action" data-verification-refresh>${translate("verificationCheckAgain")}</button></div>
            <div class="verification-panel__actions"><button class="user-edit-panel__action user-edit-panel__action--danger" type="button" data-profile-back>Back</button></div>
          </section>
          <section class="user-edit-panel__view" data-profile-view="settings" hidden>
            <div class="user-edit-panel__page-head">
              <strong>Profile details</strong>
            </div>
            <div class="user-edit-panel__page-shell user-edit-panel__page-shell--support">
              <section class="user-edit-panel__settings-shell">
                <aside class="user-edit-panel__settings-side">
                  <div class="user-edit-panel__settings-avatar">
                    <div class="user-edit-panel__settings-avatar-frame">
                      <img class="user-edit-panel__settings-avatar-image" alt="Business image" ${safeClientAvatar ? `src="${escapeHtml(safeClientAvatar)}"` : "hidden"} />
                      <span class="user-edit-panel__settings-avatar-placeholder" ${safeClientAvatar ? "hidden" : ""}>${escapeHtml(displayName.slice(0, 1).toUpperCase())}</span>
                    </div>
                    <input class="user-edit-panel__file-input" type="file" accept="image/png,image/jpeg,image/webp" hidden />
                    <div class="user-edit-panel__settings-avatar-controls">
                      <button class="user-edit-panel__action user-edit-panel__action--ghost" type="button" data-settings-avatar>Change photo</button>
                      <button class="user-edit-panel__action user-edit-panel__action--ghost" type="button" data-settings-avatar-remove ${safeClientAvatar ? "" : "hidden"}>Remove photo</button>
                    </div>
                  </div>
                </aside>
                <form class="user-edit-panel__settings-form" data-settings-form>
                  <section class="user-edit-panel__settings-block">
                    <div class="user-edit-panel__settings-block-head">
                      <strong>Basic information</strong>
                    </div>
                    <div class="user-edit-panel__settings-grid">
                      <label class="field">
                        <span>Name</span>
                        <input name="name" type="text" value="${escapeHtml(displayName)}" autocomplete="name" minlength="2" maxlength="160" required />
                      </label>
                      <label class="field">
                        <span>Business name</span>
                        <input name="businessName" type="text" value="${escapeHtml(business.name || displayName)}" autocomplete="organization" minlength="2" maxlength="160" required />
                      </label>
                      <label class="field">
                        <span>Phone</span>
                        <input name="phone" type="tel" value="${escapeHtml(clientPhone)}" autocomplete="tel" inputmode="numeric" maxlength="15" pattern="\\([0-9]{2}\\) [0-9]{4,5}-[0-9]{4}" title="Informe DDD e telefone com 10 ou 11 dígitos" placeholder="(00) 00000-0000" />
                      </label>
                    </div>
                  </section>
                  <section class="user-edit-panel__settings-block">
                    <div class="user-edit-panel__settings-grid">
                      <label class="field">
                        <span>Theme</span>
                        <select data-global-theme aria-label="Appearance theme">
                          <option value="light">Light</option>
                          <option value="dark">Dark</option>
                          <option value="system">Automatic</option>
                        </select>
                      </label>
                      <label class="field">
                        <span>Motion</span>
                        <select data-reduced-motion aria-label="Interface motion">
                          <option value="system">System default</option>
                          <option value="reduced">Reduced</option>
                        </select>
                      </label>
                      <label class="field">
                        <span>Text size</span>
                        <select data-text-size aria-label="Text size">
                          <option value="normal">Default</option>
                          <option value="large">Larger</option>
                        </select>
                      </label>
                      <label class="field">
                        <span>Contrast</span>
                        <select data-high-contrast aria-label="Color contrast">
                          <option value="false">Default</option>
                          <option value="true">High contrast</option>
                        </select>
                      </label>
                    </div>
                  </section>
                  <p class="user-edit-panel__feedback" data-settings-feedback role="status" aria-live="polite" hidden></p>
                </form>
              </section>
              <div class="user-edit-panel__actions-stack">
                <button class="user-edit-panel__action user-edit-panel__action--danger" type="button" data-profile-back>Back</button>
              </div>
            </div>
          </section>
          <section class="user-edit-panel__view" data-profile-view="updates" hidden>
            <div class="user-edit-panel__page-head">
              <strong>Updates</strong>
            </div>
            <div class="user-edit-panel__page-shell user-edit-panel__page-shell--updates">
              <div class="user-edit-panel__update-panel" data-update-panel>
                <div class="user-edit-panel__update-indicator" data-update-indicator role="status" aria-live="polite" hidden></div>
                <p data-update-current></p>
                <p data-update-notes></p>
                <button class="user-edit-panel__action" type="button" data-update-check>Check now</button>
              </div>
              <p class="user-edit-panel__feedback" data-update-feedback hidden></p>
              <div class="user-edit-panel__actions-stack">
                <button class="user-edit-panel__action user-edit-panel__action--danger" type="button" data-profile-back>Back</button>
              </div>
            </div>
          </section>
          <section class="user-edit-panel__view" data-profile-view="support" hidden>
            <div class="user-edit-panel__page-head">
              <strong>Remote support</strong>
            </div>
            <div class="user-edit-panel__page-shell">
              <p>Support is provided remotely, send an email using the button below and briefly describe what happened so our team can help!</p>
              <a class="user-edit-panel__action user-edit-panel__action--danger" href="https://mail.google.com/mail/?view=cm&amp;fs=1&amp;to=foodsystemsupport%40gmail.com&amp;su=Suporte%20Food%20System" target="_blank" rel="noopener noreferrer">Falar com o suporte</a>
              <div class="user-edit-panel__actions-stack">
                <button class="user-edit-panel__action user-edit-panel__action--danger" type="button" data-profile-back>Back</button>
              </div>
            </div>
          </section>
        </div>
      </div>
    `;
    document.body.append(backdrop, panel);
  }

  let label = profile.querySelector(".profile-label");
  if (!label) {
    label = document.createElement("span");
    label.className = "profile-label";
    label.textContent = translate("Profile");
    profile.appendChild(label);
  }
  label.setAttribute("role", "button");
  label.setAttribute("tabindex", "0");

  let closePanelTimer = 0;
  let verificationRequestSequence = 0;
  let profileTrigger = button;
  const switchProfileView = (viewName = "home") => {
    panel.classList.toggle("user-edit-panel--compact-view", viewName !== "home");
    panel.classList.toggle("user-edit-panel--home-view", viewName === "home");
    panel.classList.toggle("user-edit-panel--settings-view", viewName === "settings");
    panel.querySelectorAll("[data-profile-view]").forEach((view) => {
      const active = view.dataset.profileView === viewName;
      view.classList.toggle("is-current", active);
      view.hidden = !active;
    });
    const views = panel.querySelector(".user-edit-panel__views");
    if (views) views.scrollTop = 0;
  };

  const refreshVerification = async () => {
    const requestSequence = ++verificationRequestSequence;
    const summary = panel.querySelector("[data-verification-summary]");
    const frontendDetail = panel.querySelector('[data-verification-detail="frontend"]');
    const frontendIcon = panel.querySelector('[data-verification-icon="frontend"]');
    const detail = panel.querySelector('[data-verification-detail="api"]');
    const icon = panel.querySelector('[data-verification-icon="api"]');
    const refreshButton = panel.querySelector("[data-verification-refresh]");
    if (!summary || !frontendDetail || !frontendIcon || !detail || !icon) return;

    summary.textContent = translate("verificationChecking");
    frontendDetail.textContent = translate("verificationChecking");
    detail.textContent = translate("verificationApiChecking");
    if (refreshButton) refreshButton.disabled = true;
    const frontendAvailable = Boolean(panel.isConnected);
    const available = await pingApi();
    if (requestSequence !== verificationRequestSequence) return;
    frontendIcon.classList.toggle("is-complete", frontendAvailable);
    frontendIcon.classList.toggle("is-pending", !frontendAvailable);
    frontendIcon.setAttribute("aria-label", translate(frontendAvailable ? "verificationVerified" : "verificationNotVerified"));
    frontendIcon.innerHTML = frontendAvailable
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.4 4.3L19 7.4"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17"/></svg>';
    frontendDetail.textContent = translate(frontendAvailable ? "verificationFrontendReady" : "verificationNotVerified");
    icon.classList.toggle("is-complete", available);
    icon.classList.toggle("is-pending", !available);
    icon.setAttribute("aria-label", translate(available ? "verificationVerified" : "verificationNotVerified"));
    icon.innerHTML = available
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.4 4.3L19 7.4"/></svg>'
      : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m7 7 10 10M17 7 7 17"/></svg>';
    detail.textContent = translate(available ? "verificationApiReady" : "verificationApiFailed");
    summary.textContent = translate(frontendAvailable && available ? "verificationSummaryReady" : "verificationSummaryFailed");
    if (refreshButton) refreshButton.disabled = false;
  };

  const openPanel = () => {
    window.clearTimeout(closePanelTimer);
    closePanelTimer = 0;
    backdrop.hidden = false;
    panel.hidden = false;
    void panel.offsetWidth;
    backdrop.classList.add("is-open");
    panel.classList.add("is-open");
    document.body.classList.add("modal-open");
    button.setAttribute("aria-expanded", "true");
    requestAnimationFrame(() => {
      const currentView = panel.querySelector("[data-profile-view].is-current");
      (currentView?.querySelector("[data-verification-close]") || panel.querySelector("[data-user-edit-close]"))?.focus();
    });
  };

  const closePanel = () => {
    window.clearTimeout(closePanelTimer);
    backdrop.classList.remove("is-open");
    panel.classList.remove("is-open");
    button.setAttribute("aria-expanded", "false");
    document.body.classList.remove("modal-open");
    closePanelTimer = window.setTimeout(() => {
      if (panel.classList.contains("is-open")) return;
      backdrop.hidden = true;
      panel.hidden = true;
      closePanelTimer = 0;
      (profileTrigger.isConnected ? profileTrigger : button).focus();
    }, 220);
  };

  const openProfileSettings = (event) => {
    const target = event.target instanceof Element
      ? event.target.closest(".profile-btn, .profile-label")
      : null;
    if (!target || !profile.contains(target)) return;
    event.preventDefault();
    event.stopPropagation();
    profileTrigger = target;
    switchProfileView("home");
    openPanel();
  };

  // Delegate from document so the profile trigger continues working if the
  // sidebar is rebuilt after this panel has been initialized.
  if (document.documentElement.dataset.profileSettingsDelegate !== "true") {
    document.documentElement.dataset.profileSettingsDelegate = "true";
    document.addEventListener("click", (event) => {
      const target = event.target instanceof Element
        ? event.target.closest(".profile-btn, .profile-label")
        : null;
      if (!target || !target.closest(".profile")) return;
      openProfileSettings(event);
    });
    document.addEventListener("keydown", (event) => {
      if ((event.key !== "Enter" && event.key !== " ") || !(event.target instanceof Element)) return;
      const target = event.target.closest(".profile-label[role='button']");
      if (!target) return;
      openProfileSettings(event);
    });
  }
  backdrop.addEventListener("click", closePanel);
  panel.querySelector("[data-user-edit-close]")?.addEventListener("click", closePanel);
  document.addEventListener("keydown", (event) => {
    if (panel.hidden) return;
    if (event.key === "Escape") {
      closePanel();
      return;
    }
    if (event.key !== "Tab") return;

    const focusable = [...panel.querySelectorAll(
      'a[href]:not([hidden]), button:not([disabled]):not([hidden]), input:not([disabled]):not([hidden]), select:not([disabled]):not([hidden]), textarea:not([disabled]):not([hidden]), [tabindex]:not([tabindex="-1"]):not([hidden])',
    )].filter((element) => element.getClientRects().length > 0);
    if (!focusable.length) {
      event.preventDefault();
      panel.focus();
      return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && (document.activeElement === first || !panel.contains(document.activeElement))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !panel.contains(document.activeElement))) {
      event.preventDefault();
      first.focus();
    }
  });

  button.dataset.profileMenuBound = "true";

  button.innerHTML = `
    <svg class="profile-btn__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path fill="currentColor" d="M12 12.2a4.6 4.6 0 1 0-4.6-4.6 4.61 4.61 0 0 0 4.6 4.6Zm0 2.2c-4.15 0-7.5 2.52-7.5 5.62V21h15v-1c0-3.1-3.35-5.6-7.5-5.6Z"/>
    </svg>
  `;
  button.setAttribute("aria-label", translate("profileOf").replace("$1", displayName));

  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-haspopup", "dialog");
  button.setAttribute("aria-controls", panel.id);

  const settingsForm = panel.querySelector("[data-settings-form]");
  const settingsFeedback = panel.querySelector("[data-settings-feedback]");
  const settingsAvatarButton = panel.querySelector("[data-settings-avatar]");
  const settingsAvatarRemove = panel.querySelector("[data-settings-avatar-remove]");
  const settingsAvatarInput = panel.querySelector(".user-edit-panel__file-input");
  const settingsAvatarImage = panel.querySelector(".user-edit-panel__settings-avatar-image");
  const settingsAvatarPlaceholder = panel.querySelector(".user-edit-panel__settings-avatar-placeholder");
  const themeSelect = panel.querySelector("[data-global-theme]");
  const motionSelect = panel.querySelector("[data-reduced-motion]");
  const textSizeSelect = panel.querySelector("[data-text-size]");
  const contrastSelect = panel.querySelector("[data-high-contrast]");
  if (themeSelect) {
    let savedTheme = "light";
    try { savedTheme = localStorage.getItem("food-system-theme") || "light"; } catch { /* Default to light theme */ }
    themeSelect.value = ["light", "dark", "system"].includes(savedTheme) ? savedTheme : "light";
    themeSelect.addEventListener("change", () => {
      try { localStorage.setItem("food-system-theme", themeSelect.value); } catch { /* Apply for this page */ }
      applyAppearancePreferences();
    });
  }
  if (motionSelect) {
    let savedMotion = "system";
    try { savedMotion = localStorage.getItem("food-system-reduced-motion") || "system"; } catch { /* Follow device preference */ }
    motionSelect.value = savedMotion === "reduced" ? "reduced" : "system";
    motionSelect.addEventListener("change", () => {
      try { localStorage.setItem("food-system-reduced-motion", motionSelect.value); } catch { /* Apply for this page */ }
      applyAppearancePreferences();
    });
  }
  if (textSizeSelect) {
    let savedTextSize = "normal";
    try { savedTextSize = localStorage.getItem("food-system-text-size") || "normal"; } catch { /* Keep standard text size */ }
    textSizeSelect.value = savedTextSize === "large" ? "large" : "normal";
    textSizeSelect.addEventListener("change", () => {
      try { localStorage.setItem("food-system-text-size", textSizeSelect.value); } catch { /* Apply for this page */ }
      applyAppearancePreferences();
    });
  }
  if (contrastSelect) {
    let savedContrast = "false";
    try { savedContrast = localStorage.getItem("food-system-high-contrast") || "false"; } catch { /* Keep standard contrast */ }
    contrastSelect.value = savedContrast === "true" ? "true" : "false";
    contrastSelect.addEventListener("change", () => {
      try { localStorage.setItem("food-system-high-contrast", contrastSelect.value); } catch { /* Apply for this page */ }
      applyAppearancePreferences();
    });
  }
  let pendingAvatar = safeClientAvatar;

  const syncPanelIdentity = ({ name, email, phone, businessName, avatar }) => {
    displayName = name || businessName || "User";
    clientEmail = email || "";
    business = {
      ...business,
      name: businessName || displayName,
      email: email || business.email || "",
      phone: phone || "",
      avatar: avatar ?? business.avatar ?? "",
    };
    session = session
      ? {
          ...session,
          name: displayName,
          email: email || session.email || "",
          phone: phone || "",
        }
      : session;

    const safeAvatar = safeImageUrl(business.avatar);
    button.setAttribute("aria-label", translate("profileOf").replace("$1", displayName));
    if (label) label.textContent = translate("Profile");

    if (settingsAvatarImage) {
      if (safeAvatar) {
        settingsAvatarImage.src = safeAvatar;
        settingsAvatarImage.hidden = false;
      } else {
        settingsAvatarImage.hidden = true;
        settingsAvatarImage.removeAttribute("src");
      }
    }

    if (settingsAvatarPlaceholder) {
      settingsAvatarPlaceholder.textContent = String(business.name || displayName).slice(0, 1).toUpperCase();
      settingsAvatarPlaceholder.hidden = Boolean(safeAvatar);
    }
  };

  syncPanelIdentity({
    name: displayName,
    email: clientEmail,
    phone: clientPhone,
    businessName: business.name || displayName,
    avatar: pendingAvatar,
  });

  settingsAvatarButton?.addEventListener("click", () => settingsAvatarInput?.click());
  settingsAvatarInput?.addEventListener("change", async () => {
    const file = settingsAvatarInput.files?.[0];
    if (!file) return;
    const supportedTypes = new Set(["image/png", "image/jpeg", "image/webp"]);
    if (!supportedTypes.has(file.type) || file.size > 8 * 1024 * 1024) {
      settingsFeedback.textContent = translate("Choose a PNG, JPEG, or WebP file up to 8 MB");
      settingsFeedback.className = "user-edit-panel__feedback user-edit-panel__feedback--error";
      settingsFeedback.hidden = false;
      settingsAvatarInput.value = "";
      return;
    }

    try {
      const source = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("Could not read the image"));
        reader.readAsDataURL(file);
      });
      const image = await new Promise((resolve, reject) => {
        const preview = new Image();
        preview.onload = () => resolve(preview);
        preview.onerror = () => reject(new Error("Could not open the image"));
        preview.src = source;
      });
      if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth > 12_000 || image.naturalHeight > 12_000 || image.naturalWidth * image.naturalHeight > 40_000_000) throw new Error("Image dimensions exceed the supported limit");
      const maxDimension = 512;
      const scale = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Could not process the image");
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      pendingAvatar = canvas.toDataURL("image/jpeg", .82);
      const values = Object.fromEntries(new FormData(settingsForm).entries());
      syncPanelIdentity({
        name: String(values.name || "").trim() || displayName,
        email: String(values.email || "").trim(),
        phone: String(values.phone || "").trim(),
        businessName: String(values.businessName || "").trim() || displayName,
        avatar: pendingAvatar,
      });
      settingsAvatarRemove.hidden = false;
      settingsFeedback.textContent = "";
      settingsFeedback.className = "user-edit-panel__feedback";
      settingsFeedback.hidden = true;
    } catch {
      settingsFeedback.textContent = translate("Could not process the image");
      settingsFeedback.className = "user-edit-panel__feedback user-edit-panel__feedback--error";
      settingsFeedback.hidden = false;
    } finally {
      settingsAvatarInput.value = "";
    }
  });

  settingsAvatarRemove?.addEventListener("click", () => {
    pendingAvatar = "";
    const values = Object.fromEntries(new FormData(settingsForm).entries());
    syncPanelIdentity({
      name: String(values.name || "").trim() || displayName,
      email: String(values.email || "").trim(),
      phone: String(values.phone || "").trim(),
      businessName: String(values.businessName || "").trim() || displayName,
      avatar: "",
    });
    settingsAvatarRemove.hidden = true;
    settingsFeedback.textContent = translate("The business image will be removed when you save");
    settingsFeedback.className = "user-edit-panel__feedback";
    settingsFeedback.hidden = false;
  });

  settingsForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const submitButton = settingsForm.querySelector("[data-settings-save]");
    const formData = new FormData(settingsForm);
    const name = String(formData.get("name") || "").trim();
    const email = String(session?.email || business.email || clientEmail || "").trim().toLowerCase();
    const phone = String(formData.get("phone") || "").trim();
    const businessName = String(formData.get("businessName") || "").trim();

    if (name.length < 2 || name.length > 160 || businessName.length < 2 || businessName.length > 160 || phone.length > 40 || !/^\S+@\S+\.\S+$/.test(email)) {
      settingsFeedback.textContent = translate("Enter a name and business between 2 and 160 characters, and a valid email");
      settingsFeedback.className = "user-edit-panel__feedback user-edit-panel__feedback--error";
      settingsFeedback.hidden = false;
      return;
    }

    if (submitButton) submitButton.disabled = true;
    settingsFeedback.textContent = translate("Saving");
    settingsFeedback.className = "user-edit-panel__feedback";
    settingsFeedback.hidden = false;

    try {
      await bootstrapApi();
      if (!isUsingApi()) throw new Error("API unavailable Could not save the business");
      await saveBusinessProfileRemote({ businessName, phone, avatar: pendingAvatar });

      saveBusiness({
        name: businessName || name,
        email,
        phone,
        avatar: pendingAvatar,
      });
      saveMenuSettings({ ...getMenuSettings(), businessName });

      business = { ...business, name: businessName || name, email, phone, avatar: pendingAvatar };

      if (session) {
        setSession({
          ...session,
          name,
          email,
          phone,
        });
        session = getSession();
      }

      syncPanelIdentity({ name, email, phone, businessName, avatar: pendingAvatar });
      settingsFeedback.textContent = translate("Settings saved");
      settingsFeedback.className = "user-edit-panel__feedback user-edit-panel__feedback--success";
    } catch (error) {
      settingsFeedback.textContent = translate(error?.message || "Could not save settings");
      settingsFeedback.className = "user-edit-panel__feedback user-edit-panel__feedback--error";
    } finally {
      settingsFeedback.hidden = false;
      if (submitButton) submitButton.disabled = false;
    }
  });

  applyLegacyTranslations(panel);

  const updateCurrent = panel.querySelector("[data-update-current]");
  const updateNotes = panel.querySelector("[data-update-notes]");
  const updateFeedback = panel.querySelector("[data-update-feedback]");
  const updateCheck = panel.querySelector("[data-update-check]");
  const updateIndicator = panel.querySelector("[data-update-indicator]");

  const checkSystemUpdate = async () => {
    if (!updateFeedback) return;
    if (updateCheck) {
      updateCheck.hidden = false;
      updateCheck.disabled = true;
      updateCheck.textContent = translate("Checking for updates");
    }
    if (updateCurrent) updateCurrent.hidden = true;
    if (updateIndicator) {
      updateIndicator.hidden = false;
      updateIndicator.className = "user-edit-panel__update-indicator is-checking";
      updateIndicator.textContent = "";
      updateIndicator.setAttribute("aria-label", translate("Checking for updates"));
    }
    updateFeedback.hidden = false;
    updateFeedback.textContent = translate("Checking for updates");
    try {
      const result = await checkForSystemUpdates();
      if (result.update_available) {
        updateCurrent.textContent = translate("installedVersionNotice").replace("$1", result.current_version).replace("$2", result.available_version);
        updateCurrent.hidden = false;
        updateNotes.textContent = translate(result.notes || "The system is up to date");
        updateNotes.hidden = false;
        const canInstall = Boolean(result.download_available && window.__TAURI__?.core?.invoke);
        updateFeedback.textContent = translate(canInstall ? "A new version is ready to install" : "A new version is available. Installation is manual.");
        let installButton = panel.querySelector("[data-update-install]");
        if (canInstall && !installButton) {
          installButton = document.createElement("button");
          installButton.type = "button";
          installButton.className = "btn btn--primary";
          installButton.dataset.updateInstall = "";
          installButton.textContent = translate("Install update");
          updateFeedback.after(installButton);
        } else if (!canInstall && installButton) {
          installButton.remove();
        }
      } else {
        updateCurrent.textContent = translate("The system is up to date");
        updateCurrent.hidden = false;
        updateNotes.hidden = true;
        updateNotes.textContent = "";
        updateFeedback.hidden = true;
        updateFeedback.textContent = "";
        updateCheck.hidden = true;
      }
      if (updateIndicator) {
        updateIndicator.className = `user-edit-panel__update-indicator ${result.update_available ? "is-available" : "is-current"}`;
        updateIndicator.textContent = result.update_available ? "✓" : "×";
        updateIndicator.setAttribute("aria-label", translate(result.update_available ? "Update available" : "No updates available"));
      }
    } catch (error) {
      if (updateIndicator) {
        updateIndicator.className = "user-edit-panel__update-indicator is-error";
        updateIndicator.textContent = "!";
        updateIndicator.setAttribute("aria-label", translate("Could not check for updates"));
      }
      updateFeedback.hidden = false;
      updateFeedback.textContent = translate(error?.message || "Could not check for updates");
    } finally {
      if (updateCheck && !updateCheck.hidden) {
        updateCheck.disabled = false;
        updateCheck.textContent = translate("Check now");
      }
    }
  };

  const installUpdate = async () => {
    if (!updateFeedback) return;
    const invoke = window.__TAURI__?.core?.invoke;
    if (!invoke) {
      updateFeedback.hidden = false;
      updateFeedback.textContent = translate("Update installation requires the desktop application");
      return;
    }
    updateFeedback.hidden = false;
    updateFeedback.textContent = translate("Downloading and verifying update");
    if (updateCheck) { updateCheck.disabled = true; updateCheck.textContent = translate("Installing update"); }
    try {
      const metadata = await authorizeUpdateDownload();
      await invoke("install_update", {
        url: metadata.url,
        sha256: metadata.sha256,
        signature: metadata.signature,
        publicKey: metadata.public_key,
        version: metadata.version,
      });
      updateFeedback.textContent = translate("Update installed The application will now close");
      setTimeout(() => closeApplication(), 1500);
    } catch (error) {
      updateFeedback.textContent = translate(error?.message || "Could not install the update");
      if (updateCheck) { updateCheck.disabled = false; updateCheck.textContent = translate("Check now"); }
    }
  };

  updateCheck?.addEventListener("click", checkSystemUpdate);
  panel.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-update-install]") : null;
    if (!button) return;
    event.preventDefault();
    void installUpdate();
  });
  profile.addEventListener("click", (event) => {
    const openButton = event.target instanceof Element ? event.target.closest("[data-profile-open]") : null;
    if (!openButton || !profile.contains(openButton)) return;
    event.preventDefault();
    switchProfileView(openButton.dataset.profileOpen);
    openPanel();
    if (openButton.dataset.profileOpen === "verification") void refreshVerification();
  });

  panel.addEventListener("click", async (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest("[data-verification-refresh]")) {
      event.preventDefault();
      void refreshVerification();
      return;
    }
    if (target?.closest("[data-verification-close]")) {
      event.preventDefault();
      closePanel();
      return;
    }
    const closeButton = target?.closest("[data-action='close-app']");
    if (closeButton) {
      event.preventDefault();
      closeApplication();
      return;
    }

    const openButton = target?.closest("[data-profile-open]");
    if (openButton) {
      event.preventDefault();
      switchProfileView(openButton.dataset.profileOpen);
      if (openButton.dataset.profileOpen === "verification") void refreshVerification();
      return;
    }

    if (target?.closest("[data-profile-back]")) {
      event.preventDefault();
      switchProfileView("home");
      return;
    }
  });
};

export const initUserEditPanel = () => {
  const trigger = document.querySelector("[data-user-edit-open]");
  const panel = document.getElementById("userEditPanel");
  const backdrop = document.getElementById("userEditBackdrop");
  if (!trigger || !panel || !backdrop) return;

  const openPanel = () => {
    backdrop.hidden = false;
    panel.hidden = false;
    requestAnimationFrame(() => {
      backdrop.classList.add("is-open");
      panel.classList.add("is-open");
    });
    document.body.classList.add("modal-open");
  };

  const closePanel = () => {
    backdrop.classList.remove("is-open");
    panel.classList.remove("is-open");
    document.body.classList.remove("modal-open");
    setTimeout(() => {
      backdrop.hidden = true;
      panel.hidden = true;
    }, 220);
  };

  trigger.addEventListener("click", (event) => {
    event.preventDefault();
    openPanel();
  });

  panel.querySelectorAll("[data-user-edit-close]").forEach((item) => {
    item.addEventListener("click", closePanel);
  });

  backdrop.addEventListener("click", closePanel);
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !panel.hidden) closePanel();
  });
};

const ensureProfileTrigger = () => {
  const sidebar = document.querySelector(".menu-sidebar");
  if (!sidebar) return;
  const existingProfile = sidebar.querySelector(".menu-sidebar__profile");
  if (existingProfile) {
    sidebar.append(existingProfile);
    return;
  }

  const profile = document.createElement("div");
  profile.className = "profile menu-sidebar__profile";
  profile.innerHTML = `
    <button class="profile-btn" type="button" aria-label="${escapeHtml(translate("profile"))}">
      <svg class="profile-btn__icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <path fill="currentColor" d="M12 12.2a4.6 4.6 0 1 0-4.6-4.6 4.61 4.61 0 0 0 4.6 4.6Zm0 2.2c-4.15 0-7.5 2.52-7.5 5.62V21h15v-1c0-3.1-3.35-5.6-7.5-5.6Z"/>
      </svg>
    </button>
    <span class="profile-label">${escapeHtml(translate("profile"))}</span>
  `;
  sidebar.append(profile);
};

export const initAppShell = async ({ activeNav } = {}) => {
  requireAuth();

  ensureCanonicalSidebarNavigation(activeNav);
  bindSidebarNavigationScroll();
  const sidebarToggle = ensureSidebarToggle();
  ensureSidebarBackdrop();
  if (sidebarToggle && sidebarToggle.dataset.bound !== "true") {
    sidebarToggle.dataset.bound = "true";
    sidebarToggle.addEventListener("click", () => {
      const collapsed = document.querySelector(".menu-shell")?.dataset.sidebarState !== "collapsed";
      try {
        window.localStorage.setItem("food-system-sidebar-collapsed", String(collapsed));
      } catch {
        // The current page can still use the selected state without persistence
      }
      setSidebarCollapsedState(collapsed);
    });
  }
  ensureProfileTrigger();
  setSidebarCollapsedState(getStoredSidebarCollapsedState());
  restoreSidebarNavigationScroll();

  if (window.__foodSystemSidebarResizeBound !== true) {
    window.__foodSystemSidebarResizeBound = true;
    window.addEventListener("resize", () => setSidebarCollapsedState(getStoredSidebarCollapsedState()));
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || !document.body.classList.contains("menu-sidebar-overlay-open")) return;
      try {
        window.localStorage.setItem("food-system-sidebar-collapsed", "true");
      } catch {
        // Keep the current page usable if storage is unavailable
      }
      setSidebarCollapsedState(true);
      document.querySelector(".menu-sidebar__toggle")?.focus();
    });
  }

  await bootstrapApi();
  initProfileMenu();
  applyLegacyTranslations(document);
  document.querySelectorAll("[data-action='close-app']").forEach((button) => {
    if (button.dataset.closeAppBound === "true") return;
    button.dataset.closeAppBound = "true";
    button.addEventListener("click", (event) => {
      event.preventDefault();
      closeApplication();
    });
  });
  ensureBusinessOnboarding();

  if (!activeNav) return;

  document.querySelectorAll(".app-nav a").forEach((link) => {
    const href = link.getAttribute("href") || "";
    const isActive = href.includes(`/${activeNav}/`);
    link.classList.toggle("active", isActive);
    if (isActive) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });

  document.querySelectorAll(".menu-sidebar__nav a").forEach((link) => {
    const href = link.getAttribute("href") || "";
    const isActive = href.includes(`/${activeNav}/`) || href.includes(`${activeNav}/index.html`);
    link.classList.toggle("active", isActive);
    if (isActive) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
};

export const showToast = (message, { type = "success" } = {}) => {
  const existing = document.querySelector(".app-toast");
  if (existing) existing.remove();

  const toast = document.createElement("div");
  toast.className = `app-toast app-toast--${type}`;
  toast.textContent = message;
  document.body.appendChild(toast);

  requestAnimationFrame(() => toast.classList.add("is-visible"));
  setTimeout(() => {
    toast.classList.remove("is-visible");
    setTimeout(() => toast.remove(), 250);
  }, 2600);
};
