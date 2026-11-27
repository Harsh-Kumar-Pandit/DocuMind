import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Download,
  ExternalLink,
  FileText,
  LoaderCircle,
  RefreshCw,
  Sparkles,
  X,
} from "lucide-react";
import { Document, Page, pdfjs } from "react-pdf";
import "react-pdf/dist/Page/AnnotationLayer.css";
import "react-pdf/dist/Page/TextLayer.css";
import { chatService } from "../services/chatService";
import { buildEvidenceTextRenderer } from "../utils/evidenceHighlight";

pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url,
).toString();

function formatSize(bytes) {
  if (!bytes) return "—";
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDate(date) {
  if (!date) return "—";
  return new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(date));
}

function PdfViewerDialog({
  onClose,
  document,
  initialPage = 1,
  highlightQuote = "",
  highlightSnippet = "",
  sources = [],
}) {
  const normalizedSources = useMemo(() => {
    if (!Array.isArray(sources) || sources.length === 0) return [];
    return sources.map((src) => {
      const rawPage = Number(src?.pageNumber ?? src?.page ?? 1);
      const pageNumber =
        Number.isFinite(rawPage) && rawPage > 0 ? Math.floor(rawPage) : 1;
      const rawQuote = typeof src?.quote === "string" ? src.quote.trim() : "";
      const rawSnippet =
        typeof (src?.snippet || src?.content) === "string"
          ? (src.snippet || src.content).trim()
          : "";
      return {
        pageNumber,
        quote: rawQuote,
        snippet: rawSnippet,
        highlightText: rawQuote || rawSnippet,
      };
    });
  }, [sources]);

  const parsedInitialPage = Number(initialPage);
  const normalizedInitialPage =
    Number.isFinite(parsedInitialPage) && parsedInitialPage > 0
      ? Math.floor(parsedInitialPage)
      : normalizedSources[0]?.pageNumber || 1;
  const trimmedQuote =
    typeof highlightQuote === "string" ? highlightQuote.trim() : "";
  const trimmedSnippet =
    typeof highlightSnippet === "string" ? highlightSnippet.trim() : "";
  const fallbackHighlightText = trimmedQuote || trimmedSnippet;

  // null = show ALL evidence highlights together; number = focus a specific source
  const [selectedSourceIndex, setSelectedSourceIndex] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [pdfBlobUrl, setPdfBlobUrl] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [numPages, setNumPages] = useState(null);
  const [currentPage, setCurrentPage] = useState(normalizedInitialPage);
  const [containerWidth, setContainerWidth] = useState(0);

  const scrollContainerRef = useRef(null);
  const hasAutoScrolledRef = useRef(false);

  const activeSource =
    selectedSourceIndex !== null
      ? normalizedSources[selectedSourceIndex] || null
      : null;

  const hasEvidence =
    normalizedSources.length > 0 || fallbackHighlightText.length > 0;

  const targetEvidencePage = activeSource
    ? activeSource.pageNumber
    : normalizedInitialPage;

  const activeHighlightTexts = useMemo(() => {
    if (activeSource) {
      return activeSource.highlightText ? [activeSource.highlightText] : [];
    }
    if (normalizedSources.length > 0) {
      const pageSources = normalizedSources.filter(
        (src) => src.pageNumber === currentPage,
      );
      const list = pageSources.length > 0 ? pageSources : normalizedSources;
      return list.map((src) => src.highlightText).filter(Boolean);
    }
    return fallbackHighlightText ? [fallbackHighlightText] : [];
  }, [activeSource, normalizedSources, currentPage, fallbackHighlightText]);

  const displayedExcerpts = useMemo(() => {
    if (activeSource) {
      return activeSource.highlightText
        ? [
            {
              index: selectedSourceIndex + 1,
              pageNumber: activeSource.pageNumber,
              text: activeSource.highlightText,
            },
          ]
        : [];
    }
    if (normalizedSources.length > 0) {
      return normalizedSources
        .map((src, idx) => ({
          index: idx + 1,
          pageNumber: src.pageNumber,
          text: src.highlightText,
        }))
        .filter((item) => item.text);
    }
    return fallbackHighlightText
      ? [{ index: 1, pageNumber: normalizedInitialPage, text: fallbackHighlightText }]
      : [];
  }, [
    activeSource,
    selectedSourceIndex,
    normalizedSources,
    fallbackHighlightText,
    normalizedInitialPage,
  ]);

  const textRenderer = useMemo(
    () => buildEvidenceTextRenderer(activeHighlightTexts),
    [activeHighlightTexts],
  );

  useEffect(() => {
    let active = true;
    let createdUrl = null;

    chatService
      .getDocumentFileBlob(document.id)
      .then((blob) => {
        if (!active) return;
        createdUrl = URL.createObjectURL(blob);
        setPdfBlobUrl(createdUrl);
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        setError(err.message || "Could not load the PDF document.");
        setLoading(false);
      });

    return () => {
      active = false;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [document.id, reloadKey]);

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === "Escape") {
        onClose();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return undefined;

    const updateWidth = () => {
      const styles = window.getComputedStyle(container);
      const padLeft = parseFloat(styles.paddingLeft) || 0;
      const padRight = parseFloat(styles.paddingRight) || 0;
      const available = Math.floor(container.clientWidth - padLeft - padRight);
      if (available > 0) {
        setContainerWidth(Math.min(available, 920));
      }
    };

    const observer = new ResizeObserver(() => {
      updateWidth();
    });
    observer.observe(container);
    const frameId = requestAnimationFrame(updateWidth);

    return () => {
      cancelAnimationFrame(frameId);
      observer.disconnect();
    };
  }, [loading, error, pdfBlobUrl]);

  const scrollToHighlight = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container) return false;
    const highlightEl = container.querySelector(".evidence-highlight");
    if (!highlightEl) return false;

    const containerRect = container.getBoundingClientRect();
    const highlightRect = highlightEl.getBoundingClientRect();
    const relativeTop =
      highlightRect.top - containerRect.top + container.scrollTop;
    const targetTop = Math.max(
      0,
      relativeTop - container.clientHeight / 2 + highlightRect.height / 2,
    );
    container.scrollTo({
      top: targetTop,
      behavior: "smooth",
    });
    return true;
  }, []);

  const tryAutoScroll = useCallback(() => {
    if (
      !hasEvidence ||
      currentPage !== targetEvidencePage ||
      hasAutoScrolledRef.current
    ) {
      return;
    }
    requestAnimationFrame(() => {
      if (scrollToHighlight()) {
        hasAutoScrolledRef.current = true;
      }
    });
  }, [hasEvidence, currentPage, targetEvidencePage, scrollToHighlight]);

  const handleDocumentLoadSuccess = ({ numPages: totalPages }) => {
    setNumPages(totalPages);
    setCurrentPage((prev) => Math.min(Math.max(1, prev), totalPages || 1));
  };

  const handleDocumentLoadError = (err) => {
    setError(err?.message || "Could not render the PDF document.");
  };

  const handleDownload = () => {
    if (!pdfBlobUrl) return;
    const a = window.document.createElement("a");
    a.href = pdfBlobUrl;
    a.download = document.originalName || "document.pdf";
    window.document.body.appendChild(a);
    a.click();
    window.document.body.removeChild(a);
  };

  const handleOpenNewTab = () => {
    if (!pdfBlobUrl) return;
    window.open(pdfBlobUrl, "_blank", "noopener,noreferrer");
  };

  const handleRetry = () => {
    hasAutoScrolledRef.current = false;
    setError("");
    setNumPages(null);
    setLoading(true);
    setReloadKey((prev) => prev + 1);
  };

  const handleJumpToHighlight = () => {
    const targetPage = numPages
      ? Math.min(Math.max(1, targetEvidencePage), numPages)
      : targetEvidencePage;
    if (currentPage !== targetPage) {
      hasAutoScrolledRef.current = false;
      setCurrentPage(targetPage);
      return;
    }
    if (!scrollToHighlight()) {
      scrollContainerRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  const handleSelectSource = (indexOrNull) => {
    hasAutoScrolledRef.current = false;
    setSelectedSourceIndex(indexOrNull);

    const targetRawPage =
      indexOrNull === null
        ? normalizedInitialPage
        : normalizedSources[indexOrNull]?.pageNumber || normalizedInitialPage;
    const targetPage = numPages
      ? Math.min(Math.max(1, targetRawPage), numPages)
      : targetRawPage;

    if (currentPage !== targetPage) {
      setCurrentPage(targetPage);
    } else {
      requestAnimationFrame(() => {
        if (scrollToHighlight()) {
          hasAutoScrolledRef.current = true;
        }
      });
    }
  };

  const handlePrevPage = () => {
    setCurrentPage((prev) => Math.max(1, prev - 1));
  };

  const handleNextPage = () => {
    setCurrentPage((prev) =>
      numPages ? Math.min(numPages, prev + 1) : prev + 1,
    );
  };

  return (
    <div
      className="pdf-modal-backdrop"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="pdf-viewer-title"
    >
      <div
        className="pdf-modal-container"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="pdf-modal-header">
          <div className="pdf-modal-header-left">
            <span className="pdf-modal-icon">
              <FileText size={18} />
            </span>
            <div className="pdf-modal-title-copy">
              <h2 id="pdf-viewer-title" title={document.originalName}>
                {document.originalName}
              </h2>
              <span className="pdf-modal-meta">
                {formatSize(document.size)}
                <span className="meta-separator">·</span>
                {formatDate(document.createdAt)}
              </span>
            </div>

            {hasEvidence && (
              <div className="pdf-evidence-controls">
                <span className="pdf-evidence-badge">
                  <Sparkles size={12} />
                  <span>Showing Evidence • Page {currentPage}</span>
                </span>
                {normalizedSources.length > 1 && (
                  <div
                    className="pdf-source-pills"
                    role="tablist"
                    aria-label="Evidence sources"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={selectedSourceIndex === null}
                      className={`pdf-source-pill ${selectedSourceIndex === null ? "active" : ""}`}
                      onClick={() => handleSelectSource(null)}
                    >
                      All ({normalizedSources.length})
                    </button>
                    {normalizedSources.map((src, idx) => (
                      <button
                        key={`${src.pageNumber}-${idx}`}
                        type="button"
                        role="tab"
                        aria-selected={selectedSourceIndex === idx}
                        className={`pdf-source-pill ${selectedSourceIndex === idx ? "active" : ""}`}
                        onClick={() => handleSelectSource(idx)}
                      >
                        Source {idx + 1} · p.{src.pageNumber}
                      </button>
                    ))}
                  </div>
                )}
                <button
                  type="button"
                  className="pdf-jump-highlight-btn"
                  onClick={handleJumpToHighlight}
                  title="Jump to highlighted evidence"
                >
                  <Crosshair size={13} />
                  <span>Jump to Highlight</span>
                </button>
              </div>
            )}
          </div>

          <div className="pdf-modal-header-actions">
            {pdfBlobUrl && (
              <>
                <button
                  type="button"
                  className="pdf-action-btn"
                  onClick={handleOpenNewTab}
                  title="Open in new browser tab"
                  aria-label="Open in new browser tab"
                >
                  <ExternalLink size={15} />
                  <span>Open in tab</span>
                </button>
                <button
                  type="button"
                  className="pdf-action-btn"
                  onClick={handleDownload}
                  title="Download PDF"
                  aria-label="Download PDF"
                >
                  <Download size={15} />
                  <span>Download</span>
                </button>
              </>
            )}

            <button
              type="button"
              className="pdf-modal-close-btn"
              onClick={onClose}
              title="Close viewer (Esc)"
              aria-label="Close viewer"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Modal Content */}
        <div className="pdf-modal-body">
          {loading ? (
            <div className="pdf-modal-state loading">
              <LoaderCircle className="spin" size={32} />
              <strong>Loading document…</strong>
              <p>Fetching {document.originalName}</p>
            </div>
          ) : error ? (
            <div className="pdf-modal-state error" role="alert">
              <AlertCircle size={36} />
              <strong>Unable to display document</strong>
              <p>{error}</p>
              <button
                type="button"
                className="pdf-retry-btn"
                onClick={handleRetry}
              >
                <RefreshCw size={14} /> Retry loading
              </button>
            </div>
          ) : pdfBlobUrl ? (
            <div className="pdf-viewer-content">
              <div className="pdf-viewer-toolbar">
                <div className="pdf-page-controls">
                  <button
                    type="button"
                    className="pdf-page-nav-btn"
                    onClick={handlePrevPage}
                    disabled={currentPage <= 1}
                    aria-label="Previous page"
                  >
                    <ChevronLeft size={15} />
                    <span>Prev</span>
                  </button>
                  <span className="pdf-page-indicator">
                    Page {currentPage} of {numPages || "—"}
                  </span>
                  <button
                    type="button"
                    className="pdf-page-nav-btn"
                    onClick={handleNextPage}
                    disabled={!numPages || currentPage >= numPages}
                    aria-label="Next page"
                  >
                    <span>Next</span>
                    <ChevronRight size={15} />
                  </button>
                </div>
              </div>

              {hasEvidence && displayedExcerpts.length > 0 && (
                <div
                  className="pdf-evidence-excerpt-box"
                  role="region"
                  aria-label="Cited evidence excerpts"
                >
                  {displayedExcerpts.map((item) => (
                    <div
                      key={`${item.index}-${item.pageNumber}`}
                      className="pdf-evidence-excerpt-item"
                    >
                      <button
                        type="button"
                        className="pdf-evidence-excerpt-label"
                        onClick={() =>
                          normalizedSources.length > 1
                            ? handleSelectSource(item.index - 1)
                            : handleJumpToHighlight()
                        }
                        title={`Jump to Source ${item.index} (Page ${item.pageNumber})`}
                      >
                        <BookOpen size={12} />
                        <span>
                          {normalizedSources.length > 1
                            ? `Source ${item.index} · Page ${item.pageNumber}`
                            : `Page ${item.pageNumber}`}
                        </span>
                      </button>
                      <p className="pdf-evidence-excerpt-text">“{item.text}”</p>
                    </div>
                  ))}
                </div>
              )}

              <div
                ref={scrollContainerRef}
                className="pdf-viewer-scroll-container"
              >
                <Document
                  file={pdfBlobUrl}
                  onLoadSuccess={handleDocumentLoadSuccess}
                  onLoadError={handleDocumentLoadError}
                  loading={
                    <div className="pdf-modal-state loading">
                      <LoaderCircle className="spin" size={28} />
                      <strong>Preparing PDF pages…</strong>
                    </div>
                  }
                >
                  <div className="pdf-page-frame">
                    <Page
                      pageNumber={currentPage}
                      width={containerWidth || undefined}
                      customTextRenderer={textRenderer}
                      onRenderSuccess={tryAutoScroll}
                      onRenderTextLayerSuccess={tryAutoScroll}
                      loading={
                        <div className="pdf-page-loading">
                          <LoaderCircle className="spin" size={22} />
                          <span>Rendering page {currentPage}…</span>
                        </div>
                      }
                    />
                  </div>
                </Document>
              </div>
            </div>
          ) : (
            <div className="pdf-modal-state empty">
              <FileText size={32} />
              <strong>No document available</strong>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export default function PdfViewerModal({
  isOpen,
  onClose,
  document,
  initialPage = 1,
  highlightQuote = "",
  highlightSnippet = "",
  sources = [],
}) {
  if (!isOpen || !document) return null;
  return (
    <PdfViewerDialog
      key={`${document.id}-${initialPage}-${highlightQuote}-${highlightSnippet}-${sources?.length || 0}`}
      onClose={onClose}
      document={document}
      initialPage={initialPage}
      highlightQuote={highlightQuote}
      highlightSnippet={highlightSnippet}
      sources={sources}
    />
  );
}
