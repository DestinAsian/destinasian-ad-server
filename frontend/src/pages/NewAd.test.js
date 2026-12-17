import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { Simulate } from "react-dom/test-utils";
import NewAd from "./NewAd";
import { ConfirmProvider } from "../contexts/ConfirmContext";
import { adUnitAPI, inventoryAPI, mediaLibraryAPI } from "../services/api";

const mockToast = { notifyError: jest.fn(), notifySuccess: jest.fn() };

jest.mock("../contexts/AuthContext", () => ({ useAuth: () => ({ currentAccount: { id: "account" } }) }));
jest.mock("../contexts/ToastContext", () => ({ useToast: () => mockToast }));
jest.mock("../services/api", () => ({
  adUnitAPI: { create: jest.fn(), getAll: jest.fn() },
  inventoryAPI: { getAll: jest.fn() },
  mediaLibraryAPI: {
    list: jest.fn(), getImage: jest.fn(), upload: jest.fn(), checkDuplicate: jest.fn(),
    previewUrl: (id) => `/media-library/${id}/preview`,
  },
}));

const imageUrl = "https://example.invalid/banner.png";
let container;
let root;

beforeEach(() => {
  global.IS_REACT_ACT_ENVIRONMENT = true;
  jest.clearAllMocks();
  inventoryAPI.getAll.mockResolvedValue({ data: [{ _id: "homepage", name: "Homepage" }] });
  adUnitAPI.getAll.mockResolvedValue({ data: [{ _id: "linked-ad", inventory: "homepage", inventories: ["homepage"] }] });
  mediaLibraryAPI.list.mockResolvedValue({ data: { assets: [{ _id: "asset", name: "Saved image" }], page: 1, totalPages: 1 } });
  mediaLibraryAPI.getImage.mockResolvedValue({ data: { imageUrl } });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function fillNewAd(onReturn) {
  await act(async () => root.render(<ConfirmProvider><NewAd onReturn={onReturn} /></ConfirmProvider>));
  const form = container.querySelector("form");
  await act(async () => form.querySelector(".banner-library-open-button").click());
  const library = document.querySelector(".media-gallery-modal");
  await act(async () => library.querySelector(".banner-gallery-open").click());
  await act(async () => library.querySelector(".media-library-close").click());

  act(() => {
    for (const [selector, value] of [
      ["#name", "New test banner"],
      ["#endDate", "2099-12-31T12:00"],
      ["#clickUrl", "https://example.invalid/destination"],
      ["#altText", "A beachfront hotel"],
    ]) {
      const input = form.querySelector(selector);
      input.value = value;
      Simulate.change(input);
    }
  });

  return form;
}

const getChannelDialog = () => document.querySelector('[role="dialog"]');
const getDialogButton = (label) => [...getChannelDialog().querySelectorAll("button")]
  .find((button) => button.textContent === label);

test("Save in the Channels dialog submits the existing form payload once", async () => {
  const onReturn = jest.fn();
  let finishSave;
  adUnitAPI.create.mockImplementationOnce(() => new Promise((resolve) => { finishSave = resolve; }));
  const form = await fillNewAd(onReturn);
  const startDate = form.querySelector("#startDate").value;
  const endDate = form.querySelector("#endDate").value;

  await act(async () => {
    Simulate.submit(form);
    Simulate.submit(form);
  });

  expect(adUnitAPI.create).not.toHaveBeenCalled();
  expect(getChannelDialog().querySelector("h2").textContent).toBe("Channels");
  expect(getDialogButton("Save").disabled).toBe(true);
  expect(getChannelDialog().textContent).toContain("(1)Homepage");
  act(() => getChannelDialog().querySelector('input[type="checkbox"]').click());
  act(() => getDialogButton("Save").click());

  expect(adUnitAPI.create).toHaveBeenCalledTimes(1);
  expect(adUnitAPI.create).toHaveBeenCalledWith({
    name: "New test banner",
    imageUrl,
    clickUrl: "https://example.invalid/destination",
    altText: "A beachfront hotel",
    inventoryIds: ["homepage"],
    startDate: new Date(startDate).toISOString(),
    endDate: new Date(endDate).toISOString(),
  }, { signal: expect.any(AbortSignal) });
  expect(form.querySelector("fieldset").disabled).toBe(true);
  expect(onReturn).not.toHaveBeenCalled();

  await act(async () => finishSave({ data: { _id: "new-ad" } }));
  expect(mockToast.notifySuccess).toHaveBeenCalledWith("Banner Ad created.");
  expect(onReturn).toHaveBeenCalledTimes(1);
});

test("a failed request keeps the current values available for retry", async () => {
  const onReturn = jest.fn();
  adUnitAPI.create.mockRejectedValueOnce({ response: { data: { error: "An Ad Unit with this name already exists." } } });
  const form = await fillNewAd(onReturn);

  await act(async () => Simulate.submit(form));
  act(() => getChannelDialog().querySelector('input[type="checkbox"]').click());
  await act(async () => getDialogButton("Save").click());

  expect(mockToast.notifyError).toHaveBeenCalledWith("A Banner Ad with this name already exists.");
  expect(form.querySelector("#name").value).toBe("New test banner");
  expect(form.querySelector("fieldset").disabled).toBe(false);
  expect(onReturn).not.toHaveBeenCalled();
});

test("the field opens the channel picker and Cancel preserves the draft", async () => {
  const form = await fillNewAd(jest.fn());
  const field = form.querySelector(".new-ad-channel-trigger");
  await act(async () => field.click());
  act(() => getChannelDialog().querySelector('input[type="checkbox"]').click());
  act(() => getDialogButton("Cancel").click());
  expect(field.textContent).toContain("No ad channels selected");

  await act(async () => field.click());
  act(() => getChannelDialog().querySelector('input[type="checkbox"]').click());
  act(() => getDialogButton("Save").click());
  expect(field.textContent).toContain("Homepage");
  expect(adUnitAPI.create).not.toHaveBeenCalled();

  await act(async () => Simulate.submit(form));
  expect(getChannelDialog().querySelector('input[type="checkbox"]').checked).toBe(true);
});

test("Save & Use retries a failed media upload and updates the preview without creating a banner", async () => {
  const imageData = "data:image/png;base64,dGVzdA==";
  const file = new File(["test image"], "new-banner.png", { type: "image/png" });
  mediaLibraryAPI.checkDuplicate.mockResolvedValueOnce({ data: { asset: null } });
  mediaLibraryAPI.upload
    .mockRejectedValueOnce(new Error("Save failed"))
    .mockResolvedValueOnce({ data: { _id: "new-asset", name: file.name } });

  const readImage = jest.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(function () {
    Object.defineProperty(this, "result", { value: imageData });
    this.onload();
  });
  const decodeImage = jest.spyOn(window, "Image").mockImplementation(() => ({
    width: 64,
    height: 64,
    set src(_value) { this.onload(); },
  }));

  try {
    await act(async () => root.render(<ConfirmProvider><NewAd onReturn={jest.fn()} /></ConfirmProvider>));
    const form = container.querySelector("form");
    await act(async () => form.querySelector(".banner-library-open-button").click());
    const library = document.querySelector(".media-gallery-modal");
    const sidebar = library.querySelector(".media-library-details");

    await act(async () => Simulate.drop(sidebar, { dataTransfer: { types: ["Files"], files: [file] } }));
    expect(sidebar.querySelector(".media-library-preview-image").src).toBe(imageData);
    const save = sidebar.querySelector(".media-library-close");
    expect(save.textContent).toBe("Save & Use");
    expect(mediaLibraryAPI.upload).not.toHaveBeenCalled();
    expect(form.querySelector(".image-preview")).toBeNull();

    await act(async () => save.click());
    expect(sidebar.querySelector('[role="alert"]').textContent).toContain("Save failed");
    expect(sidebar.querySelector(".media-library-preview-image").src).toBe(imageData);
    expect(save.disabled).toBe(false);

    await act(async () => save.click());
    expect(mediaLibraryAPI.upload).toHaveBeenLastCalledWith({
      name: file.name, imageUrl: imageData, rejectDuplicate: true,
    }, expect.any(AbortSignal));
    expect(document.querySelector(".media-gallery-modal")).toBeNull();
    expect(form.querySelector(".image-preview img").src).toBe(imageData);
    expect(form.textContent).toContain("Image saved to Media Library. Save to create this banner.");
    expect(adUnitAPI.create).not.toHaveBeenCalled();
  } finally {
    readImage.mockRestore();
    decodeImage.mockRestore();
  }
});
