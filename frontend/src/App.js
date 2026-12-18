import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAuth } from "./contexts/AuthContext";
import { useConfirm, useConfirmBannerLeave } from "./contexts/ConfirmContext";
import AppHeader from "./components/AppHeader";
import MediaLibrary from "./components/MediaLibrary";
import BannerLibrary from "./pages/BannerLibrary";
import Channels from "./pages/Channels";
import NewAd from "./pages/NewAd";
import Reporting from "./pages/Reporting";
import ReportIntegrations from "./pages/ReportIntegrations";
import Login from "./pages/Login";
import Signup from "./pages/Signup";
import AccountManagement from "./pages/AccountManagement";
import ForgotPassword from "./pages/ForgotPassword";
import ResetPassword from "./pages/ResetPassword";
import Inventory from "./pages/Inventory";
import Users from "./pages/Users";
import TwoFactorSetup from "./pages/TwoFactorSetup";
import { bannerLibraryPath, getBannerLibraryChannel, getBannerLibraryPath } from "./utils/bannerLibraryRoute";
import { canManageAccount, getAccessibleAccountPage } from "./utils/accountPermissions";
import "./styles/Consistency.css";

const defaultPage = "bannerLibrary";
const pageRoutes = {
  bannerLibrary: bannerLibraryPath,
  newAd: "/new-ad",
  channels: "/channels",
  reporting: "/reporting",
  reportIntegrations: "/reporting-integrations",
  inventory: "/inventory",
  inventoryCreate: "/inventory/new",
  mediaLibrary: "/media-library",
  users: "/users",
  accounts: "/accounts",
  login: "/login",
  signup: "/signup",
  forgot: "/forgot-password",
  reset: "/reset-password",
};

const routePages = Object.entries(pageRoutes).reduce((acc, [page, path]) => {
  acc[path] = page;
  return acc;
}, {
  "/": defaultPage,
  "/dashboard": defaultPage,
  "/banner-ads": "bannerLibrary",
  "/campaigns": "bannerLibrary",
  "/ad-units": "bannerLibrary",
});

const authPages = new Set(["login", "signup", "forgot", "reset"]);
const emptyFormStatus = { dirty: false, saving: false };
const historyIndexKey = "addyPageIndex";

const getPageFromPath = () => {
  if (typeof window === "undefined") return "login";
  return routePages[window.location.pathname] || defaultPage;
};

const getChannelFromLocation = (page) => page === "bannerLibrary"
  ? getBannerLibraryChannel(window.location.search)
  : "";

const getResetTokenFromLocation = () => {
  if (typeof window === "undefined" || window.location.pathname !== "/reset-password") return "";
  return new URLSearchParams(window.location.search).get("token") || "";
};

function App() {
  const {
    isAuthenticated,
    loading,
    ownerExists,
    user,
    currentAccount,
    logout,
    sessionValidationWarning,
  } = useAuth();
  const [requestedPage, setCurrentPage] = useState(() => getPageFromPath());
  const accountRole = currentAccount?.effectiveRole;
  const currentPage = isAuthenticated ? getAccessibleAccountPage(requestedPage, accountRole) : requestedPage;
  const [libraryChannelId, setLibraryChannelId] = useState(() => getChannelFromLocation(currentPage));
  const [resetToken, setResetToken] = useState(() => getResetTokenFromLocation());
  const [headerSearch, setHeaderSearch] = useState("");
  const [selectedBanner, setSelectedBanner] = useState(null);
  const [reportingBannerUpdate, setReportingBannerUpdate] = useState(null);
  const [channelOpenRequest, setChannelOpenRequest] = useState(null);
  const [searchResume, setSearchResume] = useState(null);
  const [switchingAccount, setSwitchingAccount] = useState(false);
  const [newAdStatus, setNewAdStatus] = useState(emptyFormStatus);
  const [editStatus, setEditStatus] = useState(emptyFormStatus);
  const [channelStatus, setChannelStatus] = useState(emptyFormStatus);
  const activeForm = useRef({ status: emptyFormStatus, editing: false });
  const reportingReturn = useRef(null);
  const pageHistory = useRef(null);
  const wasAuthenticated = useRef(isAuthenticated);
  const confirmAction = useConfirm();
  const confirmBannerLeave = useConfirmBannerLeave();
  const editing = currentPage === "bannerLibrary";
  const reportingOrigin = editing && selectedBanner?.accountId === currentAccount?.id
    ? selectedBanner?.reportingOrigin : null;
  const onChannelManagementPage = currentPage === "inventory" || currentPage === "inventoryCreate";
  const formStatus = onChannelManagementPage ? channelStatus :
    editing ? editStatus : currentPage === "newAd" ? newAdStatus : emptyFormStatus;

  useLayoutEffect(() => {
    activeForm.current = { status: formStatus, editing };
  }, [formStatus, editing]);

  useLayoutEffect(() => {
    if (currentPage !== "reporting" || !reportingReturn.current) return undefined;
    const { scrollTop, trigger, table, accountId } = reportingReturn.current;
    reportingReturn.current = null;
    if (accountId !== currentAccount?.id) return undefined;

    // Restore after the editor modal releases its scroll lock.
    const frame = window.requestAnimationFrame(() => {
      const focusTarget = trigger?.isConnected ? trigger : table;
      focusTarget?.focus({ preventScroll: true });
      if (document.scrollingElement) document.scrollingElement.scrollTop = scrollTop;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [currentPage, currentAccount?.id]);

  useEffect(() => {
    if (!onChannelManagementPage || (!formStatus.dirty && !formStatus.saving)) return undefined;
    const preventUnload = (event) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", preventUnload);
    return () => window.removeEventListener("beforeunload", preventUnload);
  }, [onChannelManagementPage, formStatus.dirty, formStatus.saving]);

  useEffect(() => {
    if (window.location.pathname === "/reset-password" && window.location.search) {
      window.history.replaceState({}, "", "/reset-password");
    }
  }, []);

  useEffect(() => {
    let checkingHistory = false;
    let restoringHistory = false;

    const syncPageFromLocation = (signedOut = false) => {
      const page = signedOut ? "login" : getPageFromPath();
      const nextPage = isAuthenticated
        ? getAccessibleAccountPage(authPages.has(page) && page !== "reset" ? defaultPage : page, accountRole)
        : page;
      const nextPath = pageRoutes[nextPage];
      const channelId = getChannelFromLocation(nextPage);
      const state = window.history.state;
      const index = state?.[historyIndexKey] ?? 0;
      const shouldRedirect = (isAuthenticated || signedOut) && window.location.pathname !== nextPath;
      if (shouldRedirect || state?.[historyIndexKey] === undefined) {
        const canonicalUrl = nextPage === "bannerLibrary" ? getBannerLibraryPath(channelId) : nextPath;
        window.history.replaceState({ ...state, [historyIndexKey]: index }, "", shouldRedirect ? canonicalUrl : window.location.href);
      }
      pageHistory.current = { index, url: window.location.href };
      setCurrentPage(nextPage);
      setLibraryChannelId(channelId);
    };

    const handlePopState = async () => {
      if (restoringHistory) {
        restoringHistory = false;
        return;
      }
      if (checkingHistory) return;

      const { status, editing } = activeForm.current;
      if (isAuthenticated && (status.dirty || status.saving)) {
        checkingHistory = true;
        const canLeave = await confirmBannerLeave(status, editing);
        checkingHistory = false;
        if (!canLeave) {
          const previous = pageHistory.current;
          const index = window.history.state?.[historyIndexKey];
          if (typeof index === "number" && index !== previous.index) {
            restoringHistory = true;
            window.history.go(previous.index - index);
          } else if (window.location.href !== previous.url) {
            window.history.pushState({ [historyIndexKey]: previous.index }, "", previous.url);
          }
          return;
        }
      }

      setHeaderSearch("");
      setSelectedBanner(null);
      setChannelOpenRequest(null);
      setSearchResume(null);
      syncPageFromLocation();
    };

    const signedOut = wasAuthenticated.current && !isAuthenticated;
    wasAuthenticated.current = isAuthenticated;
    if (signedOut) {
      setResetToken("");
      setHeaderSearch("");
      setSelectedBanner(null);
      setChannelOpenRequest(null);
      setSearchResume(null);
      setNewAdStatus(emptyFormStatus);
      setEditStatus(emptyFormStatus);
      setChannelStatus(emptyFormStatus);
    }
    syncPageFromLocation(signedOut);
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [isAuthenticated, accountRole, confirmBannerLeave]);

  const pushPage = (path) => {
    const index = (pageHistory.current?.index ?? 0) + 1;
    window.history.pushState({ [historyIndexKey]: index }, "", path);
    pageHistory.current = { index, url: window.location.href };
  };

  const canLeaveForm = () => {
    const { status, editing } = activeForm.current;
    return confirmBannerLeave(status, editing);
  };

  if (loading) {
    return (
      <div
        style={{
          display: "flex",
          justifyContent: "center",
          alignItems: "center",
          minHeight: "100vh",
          fontSize: "18px",
        }}
      >
        Loading...
      </div>
    );
  }

  const handleAuthNavigate = (page) => {
    setCurrentPage(page);
    if (page !== "reset") {
      setResetToken("");
    }
    const nextPath = pageRoutes[page] || "/login";
    if (window.location.pathname !== nextPath || window.location.search) {
      pushPage(nextPath);
    }
  };

  if (currentPage === "reset" && resetToken) {
    return (
      <ResetPassword
        onNavigate={handleAuthNavigate}
        initialToken={resetToken}
      />
    );
  }

  if (!isAuthenticated) {
    const availableAuthPages = ownerExists
      ? ["forgot", "reset"]
      : ["signup", "forgot", "reset"];
    const authPage = availableAuthPages.includes(currentPage)
      ? currentPage
      : "login";
    return (
      <>
        {authPage === "login" && (
          <Login onNavigate={handleAuthNavigate} canRegister={!ownerExists} />
        )}
        {authPage === "signup" && (
          <Signup onNavigate={handleAuthNavigate} ownerExists={ownerExists} />
        )}
        {authPage === "forgot" && (
          <ForgotPassword
            onNavigate={handleAuthNavigate}
          />
        )}
        {authPage === "reset" && (
          <ResetPassword
            onNavigate={handleAuthNavigate}
            initialToken={resetToken}
          />
        )}
      </>
    );
  }

  const ownerNeedsTwoFactorSetup =
    user?.twoFactorSetupRequired;
  const navigate = (page, channelId = "") => {
    const nextPage = getAccessibleAccountPage(page, accountRole);
    if (nextPage !== "reporting" && !(currentPage === "reporting" && nextPage === "bannerLibrary")) {
      setReportingBannerUpdate(null);
    }
    setHeaderSearch("");
    setSelectedBanner(null);
    setChannelOpenRequest(null);
    setSearchResume(null);
    setCurrentPage(nextPage);
    setLibraryChannelId(channelId);
    const nextPath = nextPage === "bannerLibrary" ? getBannerLibraryPath(channelId) : pageRoutes[nextPage];
    if (nextPath && `${window.location.pathname}${window.location.search}` !== nextPath) {
      pushPage(nextPath);
    }
  };

  const handleNavigate = async (page) => {
    if (page === "newAd" && currentPage === "newAd") return;
    if (page === "inventory" && currentPage === "inventory" && (formStatus.dirty || formStatus.saving)) return;
    if (await canLeaveForm()) navigate(page);
  };

  const filterLibraryByChannel = (id) => {
    if (currentPage === "bannerLibrary") {
      const nextPath = getBannerLibraryPath(id);
      setLibraryChannelId(id);
      if (`${window.location.pathname}${window.location.search}` !== nextPath) pushPage(nextPath);
    } else {
      navigate("bannerLibrary", id);
    }
    if (id) document.scrollingElement?.scrollTo?.(0, 0);
  };

  const selectLibraryBanner = (id, origins = {}) => {
    setSelectedBanner(id ? { ...origins, id, accountId: currentAccount?.id } : null);
  };

  const searchOrigin = (id, scrollTop, status) => ({
    id, accountId: currentAccount?.id, page: currentPage, channelId: libraryChannelId,
    query: headerSearch, scrollTop, status,
  });

  const openLibraryBanner = async (id, origins) => {
    if (!await canLeaveForm()) return;
    navigate("bannerLibrary", libraryChannelId);
    selectLibraryBanner(id, origins);
  };

  const openSearchBanner = (id, scrollTop, status) =>
    openLibraryBanner(id, { searchOrigin: searchOrigin(id, scrollTop, status) });

  const openReportingBanner = (id, trigger) => openLibraryBanner(id, {
    reportingOrigin: {
      query: headerSearch,
      scrollTop: document.scrollingElement?.scrollTop ?? 0,
      trigger,
      table: trigger?.closest("table"),
    },
  });

  const openSearchChannel = async (id, scrollTop, status) => {
    if (!await canLeaveForm()) return;
    if (!canManageAccount(accountRole)) {
      filterLibraryByChannel(id);
      return;
    }
    navigate("inventory");
    setChannelOpenRequest(searchOrigin(id, scrollTop, status));
  };

  const resumeSearch = (origin) => {
    if (origin.accountId !== currentAccount?.id) return;
    navigate(origin.page, origin.channelId);
    setHeaderSearch(origin.query);
    setSearchResume(origin);
  };

  const resumeReporting = (bannerUpdate) => {
    reportingReturn.current = { ...reportingOrigin, accountId: selectedBanner.accountId };
    if (bannerUpdate) {
      setReportingBannerUpdate({ ...bannerUpdate, accountId: selectedBanner.accountId });
    }
    navigate("reporting");
    setHeaderSearch(reportingOrigin.query);
  };

  const dismissLibraryBanner = () => {
    if (reportingOrigin) resumeReporting();
    else if (selectedBanner?.searchOrigin) resumeSearch(selectedBanner.searchOrigin);
    else selectLibraryBanner(null);
  };

  if (ownerNeedsTwoFactorSetup) {
    return <TwoFactorSetup />;
  }

  return (
    <div className={onChannelManagementPage ? "app-shell inventory-shell" : "app-shell"}>
      {sessionValidationWarning && (
        <div className="session-validation-warning" role="status">
          {sessionValidationWarning} Protected actions will still be verified by the server.
        </div>
      )}
      <AppHeader
        currentPage={onChannelManagementPage ? "inventory" : currentPage}
        userName={user?.name}
        searchQuery={headerSearch}
        searchResume={searchResume?.accountId === currentAccount?.id ? searchResume : null}
        onSearchResumed={() => setSearchResume(null)}
        onSearchChange={setHeaderSearch}
        onOpenBanner={openSearchBanner}
        onOpenChannel={openSearchChannel}
        onNavigate={handleNavigate}
        onLogout={async () => {
          if (await canLeaveForm()) logout();
        }}
        accountSwitcher={{
          switching: switchingAccount,
          onSwitchingChange: setSwitchingAccount,
          disabled: formStatus.saving,
          onBeforeSwitch: canLeaveForm,
        }}
      />
      {(currentPage === "reporting" || reportingOrigin) && (
        <Reporting
          hidden={currentPage !== "reporting"}
          searchQuery={reportingOrigin?.query ?? headerSearch}
          bannerUpdate={reportingBannerUpdate?.accountId === currentAccount?.id ? reportingBannerUpdate : undefined}
          onOpenBanner={openReportingBanner}
        />
      )}
      {currentPage === "reportIntegrations" && <ReportIntegrations key={currentAccount?.id} />}
      {currentPage === "bannerLibrary" && (
        <BannerLibrary
          channelId={libraryChannelId}
          onFilterByChannel={filterLibraryByChannel}
          onClearChannel={() => filterLibraryByChannel("")}
          selectedBannerId={selectedBanner?.accountId === currentAccount?.id ? selectedBanner?.id : null}
          onSelectBanner={selectLibraryBanner}
          onDismissBanner={dismissLibraryBanner}
          onSaveBanner={reportingOrigin ? (savedBanner) => resumeReporting({ savedBanner }) : undefined}
          onDeleteBanner={reportingOrigin ? (deletedBannerId) => resumeReporting({ deletedBannerId }) : undefined}
          onEditStatusChange={setEditStatus}
        />
      )}
      {currentPage === "newAd" && (
        <NewAd
          switchingAccount={switchingAccount}
          onStatusChange={setNewAdStatus}
          onReturn={() => navigate("bannerLibrary")}
          onCancel={() => handleNavigate("bannerLibrary")}
        />
      )}
      {currentPage === "accounts" && <AccountManagement />}
      {currentPage === "mediaLibrary" && (
        <MediaLibrary
          key={currentAccount?.id}
          onReturn={() => handleNavigate("bannerLibrary")}
          confirmAction={confirmAction}
        />
      )}
      {currentPage === "channels" && (
        <Channels
          onOpenChannel={filterLibraryByChannel}
          onOpenManagement={canManageAccount(accountRole) ? () => handleNavigate("inventory") : undefined}
        />
      )}
      {onChannelManagementPage && (
        <Inventory
          searchQuery={headerSearch}
          createOnly={currentPage === "inventoryCreate"}
          channelOpenRequest={channelOpenRequest?.accountId === currentAccount?.id ? channelOpenRequest : null}
          onChannelOpenHandled={() => setChannelOpenRequest(null)}
          onCloseSearchChannel={resumeSearch}
          onStatusChange={setChannelStatus}
          onBeforeLeave={canLeaveForm}
          onOpenCreate={() => handleNavigate("inventoryCreate")}
          onReturnToList={() => handleNavigate("inventory")}
          onCreated={() => navigate("inventory")}
        />
      )}
      {currentPage === "users" && <Users key={currentAccount?.id} />}
      <footer className="app-empty-footer" data-app-fixed-footer aria-hidden="true" />
    </div>
  );
}

export default App;
