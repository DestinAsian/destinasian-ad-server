import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import addyLogo from "../assets/addy-logo-pdf.png";
import AccountSelector from "./AccountSelector";
import HeaderSearchResults from "./HeaderSearchResults";
import UiIcon from "./UiIcon";
import { useAuth } from "../contexts/AuthContext";
import "../styles/AppHeader.css";

const navigationLinks = [
  ["bannerLibrary", "Banner Library"],
  ["newAd", "New Ad"],
  ["channels", "Channels"],
  ["reporting", "Reporting"],
];
const adminLinks = [
  ["users", "Users"],
  ["accounts", "My Accounts"],
  ["inventory", "Channel Management"],
  ["mediaLibrary", "Media Library"],
];

const searchablePages = new Set(["bannerLibrary", "newAd", "channels", "reporting", "inventory"]);
const mobileHeaderQuery = "(max-width: 767px)";

export default function AppHeader({
  currentPage,
  userName,
  searchQuery,
  searchResume,
  onSearchResumed,
  onSearchChange,
  onOpenBanner,
  onOpenChannel,
  onNavigate,
  onLogout,
  accountSwitcher,
}) {
  const { currentAccount, sessionValidationWarning, user } = useAuth();
  const [openPanel, setOpenPanel] = useState(null);
  const [searchScroll, setSearchScroll] = useState(null);
  const [searchStatus, setSearchStatus] = useState("");
  const [isMobile, setIsMobile] = useState(() => window.matchMedia?.(mobileHeaderQuery).matches ?? false);
  const headerRef = useRef(null);
  const searchAreaRef = useRef(null);
  const searchButtonRef = useRef(null);
  const searchInputRef = useRef(null);
  const searchPanelRef = useRef(null);
  const menuAreaRef = useRef(null);
  const menuButtonRef = useRef(null);
  const menuLinksRef = useRef(null);
  const accountAreaRef = useRef(null);
  const accountButtonRef = useRef(null);

  useEffect(() => {
    setOpenPanel(null);
    setSearchScroll(null);
    setSearchStatus("");
  }, [currentPage, currentAccount?.id]);

  useEffect(() => {
    if (!searchResume) return;
    setSearchScroll(searchResume);
    setSearchStatus(searchResume.status ?? "");
    setOpenPanel("search");
    onSearchResumed();
  }, [onSearchResumed, searchResume]);

  useLayoutEffect(() => {
    const header = headerRef.current;
    const root = document.documentElement;
    const updateHeaderBottom = () => {
      const bottom = `${Math.max(0, header.getBoundingClientRect().bottom)}px`;
      if (root.style.getPropertyValue("--app-header-bottom") !== bottom) {
        root.style.setProperty("--app-header-bottom", bottom);
      }
    };

    updateHeaderBottom();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(updateHeaderBottom) : null;
    observer?.observe(header, { box: "border-box" });
    if (header.previousElementSibling) observer?.observe(header.previousElementSibling);
    window.addEventListener("resize", updateHeaderBottom);
    window.addEventListener("scroll", updateHeaderBottom, { passive: true });

    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", updateHeaderBottom);
      window.removeEventListener("scroll", updateHeaderBottom);
      root.style.removeProperty("--app-header-bottom");
    };
  }, [sessionValidationWarning]);

  useLayoutEffect(() => {
    if (openPanel !== "search") return undefined;

    const header = headerRef.current;
    const panel = searchPanelRef.current;
    const shell = header.closest(".app-shell");
    let footer = null;
    const fitPanel = () => {
      const viewportBottom = document.documentElement.clientHeight;
      const footerTop = footer?.getBoundingClientRect().top ?? viewportBottom;
      const panelTop = panel.getBoundingClientRect().top;
      const panelBottom = Math.min(footerTop, viewportBottom);
      panel.style.blockSize = `${Math.max(0, panelBottom - panelTop)}px`;
    };

    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(fitPanel) : null;
    observer?.observe(header);
    const observeFooter = () => {
      const nextFooter = shell?.querySelector("[data-app-fixed-footer]") ?? null;
      if (nextFooter === footer) return;
      if (footer) observer?.unobserve(footer);
      footer = nextFooter;
      if (footer) observer?.observe(footer);
      fitPanel();
    };
    observeFooter();
    fitPanel();
    const footerChanges = new MutationObserver(observeFooter);
    if (shell) footerChanges.observe(shell, { childList: true, subtree: true });
    window.addEventListener("resize", fitPanel);
    window.addEventListener("scroll", fitPanel, { passive: true });

    return () => {
      observer?.disconnect();
      footerChanges.disconnect();
      window.removeEventListener("resize", fitPanel);
      window.removeEventListener("scroll", fitPanel);
      panel.style.removeProperty("block-size");
    };
  }, [openPanel, isMobile]);

  useEffect(() => {
    if (!openPanel) return undefined;

    const panels = {
      search: [searchAreaRef.current, searchButtonRef.current],
      menu: [menuAreaRef.current, menuButtonRef.current],
      account: [accountAreaRef.current, accountButtonRef.current],
    };
    const [area, trigger] = panels[openPanel];

    if (openPanel === "search") searchInputRef.current?.focus();
    if (openPanel === "menu") menuLinksRef.current?.querySelector("button")?.focus();

    const closeOnOutsidePress = (event) => {
      if (!area?.contains(event.target)) setOpenPanel(null);
    };

    const closeOnEscape = (event) => {
      if (event.key !== "Escape") return;
      if (area?.contains(document.activeElement)) trigger?.focus();
      setOpenPanel(null);
    };

    document.addEventListener("pointerdown", closeOnOutsidePress);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePress);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [openPanel, isMobile]);

  useEffect(() => {
    const mobile = window.matchMedia?.(mobileHeaderQuery);
    const updateLayout = ({ matches }) => {
      setIsMobile(matches);
      if (!matches) setOpenPanel((panel) => panel === "menu" ? null : panel);
    };
    mobile?.addEventListener("change", updateLayout);
    return () => mobile?.removeEventListener("change", updateLayout);
  }, []);

  const togglePanel = (panel) => {
    setSearchScroll(null);
    setOpenPanel((current) => (current === panel ? null : panel));
  };

  const navigate = (page) => {
    if (openPanel === "menu") menuButtonRef.current?.focus();
    setOpenPanel(null);
    onNavigate(page);
  };

  const updateSearchQuery = (value) => {
    setSearchScroll(null);
    if (!value.trim()) setSearchStatus("");
    onSearchChange(value);
  };

  const selectSearchResult = (openResult, id, scrollTop) => {
    searchButtonRef.current?.focus();
    setSearchScroll(null);
    setOpenPanel(null);
    openResult(id, scrollTop, searchStatus);
  };

  const searchControl = (
    <div className="app-search" ref={searchAreaRef}>
      <button
        ref={searchButtonRef}
        type="button"
        className={`app-nav-button app-search-button${searchQuery ? " has-query" : ""}`}
        aria-label="Search"
        aria-expanded={openPanel === "search"}
        aria-controls="app-header-search"
        disabled={!searchablePages.has(currentPage)}
        onClick={() => togglePanel("search")}
      >
        <UiIcon name="search" size={22} />
      </button>
      <div
        ref={searchPanelRef}
        id="app-header-search"
        className="app-search-panel filter-popover"
        hidden={openPanel !== "search"}
      >
        <div className="app-search-field">
          <input
            ref={searchInputRef}
            type="search"
            value={searchQuery}
            onChange={(event) => updateSearchQuery(event.target.value)}
            placeholder="Search Banner Ads or Channels…"
            aria-label="Search Banner Ads or Channels"
          />
          {searchQuery && (
            <button
              type="button"
              className="filter-popover-close app-search-clear"
              aria-label="Clear search"
              onClick={() => {
                updateSearchQuery("");
                searchInputRef.current?.focus();
              }}
            >
              <UiIcon name="close" size={18} />
            </button>
          )}
        </div>
        {openPanel === "search" && currentAccount?.id && (
          <HeaderSearchResults
            key={currentAccount.id}
            query={searchQuery}
            statusFilter={searchStatus}
            onStatusChange={setSearchStatus}
            initialScrollTop={searchScroll?.query === searchQuery ? searchScroll.scrollTop : null}
            onSelectBanner={(id, scrollTop) => selectSearchResult(onOpenBanner, id, scrollTop)}
            onSelectChannel={(id, scrollTop) => selectSearchResult(onOpenChannel, id, scrollTop)}
          />
        )}
      </div>
    </div>
  );

  const mainMenu = (
    <div className="app-main-menu" ref={menuAreaRef}>
      <button
        ref={menuButtonRef}
        type="button"
        className="app-nav-button app-menu-toggle"
        aria-label="Menu"
        aria-expanded={openPanel === "menu"}
        aria-controls="app-header-menu"
        onClick={() => togglePanel("menu")}
      >
        <UiIcon name={openPanel === "menu" ? "close" : "menu"} size={22} />
      </button>
      <div className="app-nav-links" id="app-header-menu" data-open={openPanel === "menu"} ref={menuLinksRef}>
        {navigationLinks.map(([page, label]) => (
          <button
            key={page}
            type="button"
            className="app-nav-button"
            aria-current={currentPage === page ? "page" : undefined}
            onClick={() => navigate(page)}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
  const accountSelect = <AccountSelector {...accountSwitcher} />;
  const profileControl = (
    <div className="app-account" ref={accountAreaRef}>
      <button
        ref={accountButtonRef}
        type="button"
        className="app-account-button"
        aria-label={userName ? `Account menu for ${userName}` : "Account menu"}
        aria-expanded={openPanel === "account"}
        aria-controls="app-account-actions"
        onClick={() => togglePanel("account")}
      >
        {userName && <span className="app-greeting">Welcome, <strong>{userName}</strong></span>}
        <span className="app-account-avatar"><UiIcon name="user" size={20} /></span>
        <UiIcon name="chevron-down" size={14} className="app-account-chevron" />
      </button>

      <div id="app-account-actions" className="app-nav-dropdown-menu" hidden={openPanel !== "account"}>
        <div role="group" aria-labelledby="app-admin-label">
          <p id="app-admin-label" className="app-account-section-label">Admin</p>
          {adminLinks.map(([page, label]) => (
            <button
              key={page}
              type="button"
              className="app-nav-dropdown-item"
              aria-current={currentPage === page ? "page" : undefined}
              onClick={() => navigate(page)}
            >
              {label}
            </button>
          ))}
          {(currentAccount?.effectiveRole ?? user?.role) === "owner" && (
            <button
              type="button"
              className="app-nav-dropdown-item"
              aria-current={currentPage === "reportIntegrations" ? "page" : undefined}
              onClick={() => navigate("reportIntegrations")}
            >
              Reporting Integrations
            </button>
          )}
        </div>
        <button type="button" className="app-nav-dropdown-item app-logout-button" onClick={onLogout}>
          Logout
        </button>
      </div>
    </div>
  );

  return (
    <header className="app-topbar" ref={headerRef}>
      <h1 className="app-title">
        <img className="app-title-logo" src={addyLogo} width="283" height="283" alt="addy" />
      </h1>

      <nav className="app-header-nav" aria-label="Main navigation">
        {isMobile && accountSelect}
        {searchControl}
        {isMobile && profileControl}
        {mainMenu}
      </nav>

      {!isMobile && (
        <div className="app-header-account-controls">
          {accountSelect}
          {profileControl}
        </div>
      )}
    </header>
  );
}
