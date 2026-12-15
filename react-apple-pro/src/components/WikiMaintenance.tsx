import { useState } from "react";
import { ChevronRight, ShieldCheck } from "lucide-react";
import { ApiError } from "../core/gateway";
import { useApi } from "../core/hooks";
import { query } from "../core/types";
import {
  wikiApi,
  wikiPageHref,
  type WikiMaintenancePreview,
  type WikiSourceCoverage,
} from "../core/wiki";
import { Loading } from "./ui";
import { WikiError } from "./WikiEvidence";

const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 1 });

export function WikiMaintenance({
  coverageEnabled,
  previewEnabled,
  revision,
  publishedRevision,
}: {
  coverageEnabled: boolean;
  previewEnabled: boolean;
  revision?: number;
  publishedRevision?: number;
}) {
  const [open, setOpen] = useState(false);
  const snapshot = revision ?? publishedRevision;
  const params = snapshot ? { revision: snapshot } : undefined;
  const health = useApi<{ source_coverage?: WikiSourceCoverage }>(
    open && coverageEnabled ? wikiApi("health", params) : null,
  );
  const maintenance = useApi<WikiMaintenancePreview>(
    open && previewEnabled ? wikiApi("maintenance-preview", params) : null,
  );
  const coverage = health.data?.source_coverage;
  const preview = maintenance.data;
  const healthError = health.error instanceof ApiError && health.error.status === 404 ? null : health.error;
  const previewError = maintenance.error instanceof ApiError && maintenance.error.status === 404 ? null : maintenance.error;
  const loading = health.isLoading || maintenance.isLoading;

  if (!coverageEnabled && !previewEnabled) return null;

  return (
    <details className="wiki-maintenance" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <ShieldCheck size={16} aria-hidden="true" />
        <span>来源覆盖与链接维护</span>
        <ChevronRight size={15} className="wiki-maintenance-chevron" aria-hidden="true" />
      </summary>
      {open && (
        <div className="wiki-maintenance-body">
          {loading && <Loading label="正在加载维护信息" />}
          <WikiError error={healthError} retry={() => void health.refetch()} />
          <WikiError error={previewError} retry={() => void maintenance.refetch()} />
          {!loading && !healthError && !previewError && !coverage && !preview && (
            <p className="wiki-muted">当前网关暂无维护信息。</p>
          )}
          {coverage && (
            <div className="wiki-maintenance-card">
              <h3>论文来源覆盖</h3>
              <p className="wiki-muted">以该 Wiki 版本中已收录且有效的论文来源为准。</p>
              {coverage.coverage_ratio === null ? (
                <p>该版本尚无已收录的有效论文来源。</p>
              ) : (
                <>
                  <p className="wiki-coverage-stat">
                    <strong>{percent.format(coverage.coverage_ratio)}</strong>
                    <span>
                      已引用 {coverage.cited_paper_sources} / {coverage.active_paper_sources} 个来源
                    </span>
                  </p>
                  <div className="wiki-coverage-bar" aria-hidden="true">
                    <span
                      style={{
                        width: `${Math.max(0, Math.min(100, coverage.coverage_ratio * 100))}%`,
                      }}
                    />
                  </div>
                </>
              )}
              {coverage.uncited_paper_sources > 0 && (
                <>
                  <p>{coverage.uncited_paper_sources} 个来源尚未被知识页引用</p>
                  <ul aria-label="未引用的论文来源">
                    {coverage.uncited_sources.map((source) => (
                      <li key={source.source_id}>
                        <a href={"#/library?" + query({ paper: source.paper_id })}>{source.title}</a>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}
          {preview && (
            <div className="wiki-maintenance-card">
              <h3>{revision ? "当时可补的链接" : "后台补链预览"}</h3>
              {preview.candidates.length === 0 ? (
                <p className="wiki-muted">该版本暂无待补链接。</p>
              ) : (
                <ul aria-label="待自动补齐的知识页链接">
                  {preview.candidates.map((candidate) => (
                    <li key={`${candidate.from_page_id}:${candidate.to_page_id}`}>
                      <div>
                        <a href={wikiPageHref(candidate.from_page_id, revision)}>{candidate.from_page_title || candidate.from_page_id}</a>
                        {" → "}
                        <a href={wikiPageHref(candidate.to_page_id, revision)}>{candidate.to_page_title || candidate.to_page_id}</a>
                      </div>
                      <small>
                        {candidate.reasons.map((reason) => reason === "missing_backlink"
                          ? "缺少反向链接"
                          : `共同引用 ${candidate.shared_paper_ids.length} 篇论文`).join(" · ")}
                      </small>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </details>
  );
}
