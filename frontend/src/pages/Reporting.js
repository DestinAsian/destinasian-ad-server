import React, { useState } from "react";
import { ReportNotices } from "../components/AdUnitReport";
import { getBannerDeliveryMarker } from "../components/BannerDeliveryMarker";
import ReportingBannerPopover from "../components/ReportingBannerPopover";
import ReportingChannelPopover from "../components/ReportingChannelPopover";
import ReportingDatesPopover from "../components/ReportingDatesPopover";
import ReportingFilters from "../components/ReportingFilters";
import ReportingTable from "../components/ReportingTable";
import { useAuth } from "../contexts/AuthContext";
import useAdUnitReport from "../hooks/useAdUnitReport";
import { getBannerDeliveryStatusBySchedule } from "../utils/deliveryEligibility";
import "../styles/Dashboard.css";
import "../styles/Reporting.css";

function ReportContent({ searchQuery, bannerUpdate, onOpenBanner, hidden }) {
  const {
    dates, setDates, banners, channels, bannerId, setBannerId, channelId, setChannelId,
    loading, optionsLoading, reportError, hasReport, optionsError, dateError, breakdown, retry,
  } = useAdUnitReport(searchQuery, bannerUpdate);
  const [selectedStatus, setSelectedStatus] = useState("");
  const now = Date.now();
  const bannerOptions = banners.map((banner) => ({ banner, status: getBannerDeliveryStatusBySchedule(banner, now) }));
  const statusByBannerId = new Map(bannerOptions.map(({ banner, status }) => [banner._id, status]));
  const matchesStatus = ({ status }) => !selectedStatus || status === selectedStatus;
  const statusFilter = {
    value: selectedStatus,
    label: getBannerDeliveryMarker(selectedStatus, { includeRunningAndEnded: true }),
    onToggle: (status) => setSelectedStatus((current) => current === status ? "" : status),
    onClear: () => setSelectedStatus(""),
  };
  const visibleBreakdown = breakdown.filter(({ banner }) =>
    !selectedStatus || statusByBannerId.get(banner._id) === selectedStatus);

  const fields = [
    {
      key: "dates", label: "Dates",
      renderPopover: (popoverProps) => (
        <ReportingDatesPopover {...popoverProps} dates={dates} onApply={setDates} />
      ),
    },
    {
      key: "ad-unit", label: "Select Banner Ad", shortLabel: "Banner",
      renderPopover: (popoverProps) => (
        <ReportingBannerPopover
          {...popoverProps}
          options={bannerOptions.filter(matchesStatus)}
          selectedId={bannerId}
          statusFilter={statusFilter}
          loading={optionsLoading}
          error={optionsError}
          onSelect={setBannerId}
          onRetry={retry}
        />
      ),
    },
    {
      key: "channel", label: "Select Channels", shortLabel: "Channels",
      renderPopover: (popoverProps) => (
        <ReportingChannelPopover
          {...popoverProps}
          channels={channels}
          banners={banners}
          selectedId={channelId}
          loading={optionsLoading}
          error={optionsError}
          onSelect={setChannelId}
          onRetry={retry}
        />
      ),
    },
  ];

  return (
    <>
      <ReportNotices dateError={dateError} reportError={reportError} optionsError={optionsError} retry={retry} />
      {!dateError && (!reportError || hasReport) && !optionsError && (
        <ReportingTable
          breakdown={visibleBreakdown}
          loading={loading || optionsLoading}
          onOpenBanner={onOpenBanner}
        />
      )}
      {!hidden && <ReportingFilters fields={fields} singleRow />}
    </>
  );
}

export default function Reporting({ searchQuery = "", bannerUpdate, onOpenBanner, hidden = false }) {
  const { currentAccount } = useAuth();

  return (
    <main className="reporting-page" aria-label="Reporting" hidden={hidden}>
      <div className="reporting-content">
        {currentAccount?.id ? (
          <ReportContent
            key={currentAccount.id}
            searchQuery={searchQuery}
            bannerUpdate={bannerUpdate}
            onOpenBanner={onOpenBanner}
            hidden={hidden}
          />
        ) : (
          <p className="no-data">No account is available.</p>
        )}
      </div>
    </main>
  );
}
