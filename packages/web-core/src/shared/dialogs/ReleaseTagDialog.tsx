import { useEffect, useMemo, useState } from 'react';
import { create, useModal } from '@ebay/nice-modal-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircleIcon,
  GitBranchIcon,
  SpinnerIcon,
  TagIcon,
  WarningIcon,
} from '@phosphor-icons/react';
import { Button } from '@vibe/ui/components/Button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@vibe/ui/components/KeyboardDialog';
import { Alert, AlertDescription } from '@vibe/ui/components/Alert';
import { defineModal } from '@/shared/lib/modals';
import { repoApi } from '@/shared/lib/api';
import type { CreateReleaseTagResponse } from 'shared/types';

export interface ReleaseTagDialogProps {
  repoId: string;
  repoName: string;
  projectId?: string | null;
}

const stripLeadingV = (val: string) => val.trim().replace(/^v/i, '');

/**
 * Preflight & confirmation dialog for creating and pushing a git release tag
 * anchored strictly to the repo's canonical target branch (e.g. `main`).
 */
const ReleaseTagDialogImpl = create<ReleaseTagDialogProps>(
  ({ repoId, repoName, projectId }) => {
    const modal = useModal();
    const queryClient = useQueryClient();

    const {
      data: preflight,
      isLoading,
      error: loadError,
      refetch,
    } = useQuery({
      queryKey: ['repo-release-preflight', repoId, projectId ?? null],
      queryFn: () => repoApi.getReleasePreflight(repoId, projectId),
      staleTime: 5_000,
    });

    const [tagName, setTagName] = useState('');
    const [message, setMessage] = useState('');
    const [messageEdited, setMessageEdited] = useState(false);
    const [pushTargetBranch, setPushTargetBranch] = useState(true);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [submitError, setSubmitError] = useState<string | null>(null);
    const [releaseResult, setReleaseResult] =
      useState<CreateReleaseTagResponse | null>(null);

    useEffect(() => {
      if (!preflight || releaseResult) return;
      if (!tagName && preflight.suggested_tag) {
        setTagName(preflight.suggested_tag);
      }
    }, [preflight, releaseResult, tagName]);

    useEffect(() => {
      if (!preflight || messageEdited || releaseResult) return;
      const effectiveTag = tagName.trim() || preflight.suggested_tag || '';
      if (!effectiveTag) return;
      const summary = preflight.head_summary?.trim();
      setMessage(
        summary
          ? `Release ${effectiveTag}: ${summary}`
          : `Release ${effectiveTag}`
      );
    }, [preflight, tagName, messageEdited, releaseResult]);

    const trimmedTag = tagName.trim();
    const isDuplicateTag = useMemo(() => {
      if (!trimmedTag || !preflight) return false;
      return preflight.existing_tags.includes(trimmedTag);
    }, [preflight, trimmedTag]);

    const versionMismatchWarning = useMemo(() => {
      if (!preflight?.detected_manifest_version || !trimmedTag) return null;
      if (
        stripLeadingV(preflight.detected_manifest_version) ===
        stripLeadingV(trimmedTag)
      ) {
        return null;
      }
      const source = preflight.detected_manifest_source ?? 'manifest';
      return `Version trong ${source} trên "${preflight.target_branch}" đang là ${preflight.detected_manifest_version}, khác với tag ${trimmedTag}.`;
    }, [preflight, trimmedTag]);

    const unmergedIssuesWarning = useMemo(() => {
      const issues = preflight?.unmerged_review_issues ?? [];
      if (issues.length === 0) return null;
      return `Còn ${issues.length} card đang chờ review chưa merge: ${issues.join(', ')}.`;
    }, [preflight]);

    const canSubmit = Boolean(
      preflight &&
        !preflight.is_direct_folder &&
        preflight.has_remote &&
        preflight.head_oid &&
        trimmedTag &&
        !isDuplicateTag &&
        !isSubmitting &&
        !releaseResult
    );

    const handleSubmit = async () => {
      if (!canSubmit || !preflight) return;
      setIsSubmitting(true);
      setSubmitError(null);
      try {
        const res = await repoApi.createReleaseTag(repoId, {
          tag_name: trimmedTag,
          message: message.trim() || undefined,
          push_target_branch: pushTargetBranch,
          await_approval: false,
          project_id: projectId ?? undefined,
          expected_head_oid: preflight.head_oid ?? undefined,
        });
        setReleaseResult(res);
        await queryClient.invalidateQueries({
          queryKey: ['repo-release-preflight', repoId],
        });
        await refetch();
      } catch (err) {
        setSubmitError(err instanceof Error ? err.message : String(err));
      } finally {
        setIsSubmitting(false);
      }
    };

    const shortSha = preflight?.head_oid
      ? preflight.head_oid.slice(0, 7)
      : null;

    return (
      <Dialog
        open={modal.visible}
        uncloseable={isSubmitting}
        onOpenChange={(open) => {
          if (!open) modal.hide();
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <TagIcon className="size-4 text-brand" weight="duotone" />
              <span>Đóng Tag &amp; Phát hành</span>
              <span className="rounded border border-border bg-secondary px-1.5 py-0.5 font-mono text-xs text-normal">
                {repoName}
              </span>
            </DialogTitle>
            <DialogDescription>
              Luôn neo tag cố định trên nhánh chuẩn{' '}
              <code>{preflight?.target_branch ?? 'main'}</code>, tự đẩy các
              commit local còn thiếu lên remote trước khi push tag.
            </DialogDescription>
          </DialogHeader>

          {isLoading ? (
            <div className="flex items-center gap-2 py-6 text-sm text-low">
              <SpinnerIcon className="size-4 animate-spin" />
              <span>Đang kiểm tra nhánh phát hành &amp; tag hiện có…</span>
            </div>
          ) : loadError ? (
            <Alert variant="destructive">
              <AlertDescription>
                {loadError instanceof Error
                  ? loadError.message
                  : String(loadError)}
              </AlertDescription>
            </Alert>
          ) : preflight ? (
            <div className="space-y-3 text-xs">
              <div className="space-y-2 rounded-md border border-border bg-secondary/50 p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-low">Nhánh phát hành cố định:</span>
                  <span className="inline-flex items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 font-mono text-[11px] text-emerald-300">
                    <GitBranchIcon className="size-3" weight="bold" />
                    {preflight.target_branch}
                    {shortSha ? ` @ ${shortSha}` : ''}
                  </span>
                </div>
                {preflight.head_summary && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="shrink-0 text-low">Commit đầu bảng:</span>
                    <span className="truncate font-mono text-high">
                      {preflight.head_summary}
                    </span>
                  </div>
                )}
                {preflight.detected_manifest_version && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-low">Version trên nhánh:</span>
                    <span className="rounded bg-panel px-1.5 py-0.5 font-mono text-high">
                      {preflight.detected_manifest_source} ={' '}
                      {preflight.detected_manifest_version}
                    </span>
                  </div>
                )}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-low">Tag gần nhất:</span>
                  <span className="font-mono text-normal">
                    {preflight.latest_tag ?? 'Chưa có tag nào'}
                  </span>
                </div>
              </div>

              {!preflight.has_remote && (
                <Alert variant="destructive">
                  <AlertDescription>
                    Repository chưa cấu hình git remote (origin) nên không thể
                    push tag lên GitHub/remote.
                  </AlertDescription>
                </Alert>
              )}

              {!releaseResult && isDuplicateTag && (
                <Alert variant="destructive">
                  <AlertDescription>
                    Tag <code>{trimmedTag}</code> đã tồn tại trong repo. Hãy
                    chọn tên tag mới để tránh ghi đè lịch sử phát hành.
                  </AlertDescription>
                </Alert>
              )}

              {!releaseResult &&
                !isDuplicateTag &&
                (versionMismatchWarning || unmergedIssuesWarning) && (
                  <Alert>
                    <WarningIcon className="size-4 text-warning" />
                    <AlertDescription className="space-y-1 text-warning">
                      {versionMismatchWarning && (
                        <div>{versionMismatchWarning}</div>
                      )}
                      {unmergedIssuesWarning && (
                        <div>{unmergedIssuesWarning}</div>
                      )}
                    </AlertDescription>
                  </Alert>
                )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="block space-y-1">
                  <span className="text-low">Tên Tag mới</span>
                  <input
                    type="text"
                    value={tagName}
                    onChange={(e) => {
                      setTagName(e.target.value);
                      setSubmitError(null);
                    }}
                    placeholder="v1.3.0"
                    disabled={isSubmitting || Boolean(releaseResult)}
                    className="w-full rounded-md border border-border bg-primary px-2.5 py-1.5 font-mono text-sm text-high focus:border-brand focus:outline-none disabled:opacity-60"
                  />
                </label>
                <label className="block space-y-1">
                  <span className="text-low">Remote đích</span>
                  <input
                    type="text"
                    readOnly
                    value={
                      preflight.remote_name
                        ? `${preflight.remote_name}${preflight.remote_url ? ` (${preflight.remote_url})` : ''}`
                        : 'Không có remote'
                    }
                    className="w-full rounded-md border border-border bg-secondary px-2.5 py-1.5 font-mono text-xs text-low"
                  />
                </label>
              </div>

              <label className="block space-y-1">
                <span className="text-low">
                  Ghi chú Annotated Tag (<code>git tag -a</code>)
                </span>
                <textarea
                  rows={2}
                  value={message}
                  onChange={(e) => {
                    setMessageEdited(true);
                    setMessage(e.target.value);
                  }}
                  disabled={isSubmitting || Boolean(releaseResult)}
                  className="w-full rounded-md border border-border bg-primary px-2.5 py-1.5 text-xs text-normal focus:border-brand focus:outline-none disabled:opacity-60"
                />
              </label>

              {preflight.commits_ahead > 0 ? (
                <label className="flex cursor-pointer items-center gap-2 text-normal select-none">
                  <input
                    type="checkbox"
                    checked={pushTargetBranch}
                    onChange={(e) => setPushTargetBranch(e.target.checked)}
                    disabled={isSubmitting || Boolean(releaseResult)}
                    className="rounded accent-brand"
                  />
                  <span>
                    Tự động push {preflight.commits_ahead} commit local trên{' '}
                    <code>{preflight.target_branch}</code> trước khi push tag
                  </span>
                </label>
              ) : (
                <p className="text-low">
                  Nhánh <code>{preflight.target_branch}</code> đã đồng bộ với{' '}
                  <code>{preflight.remote_name ?? 'origin'}</code> (0 commit chờ
                  push).
                </p>
              )}

              {submitError && (
                <Alert variant="destructive">
                  <AlertDescription>{submitError}</AlertDescription>
                </Alert>
              )}

              {releaseResult && (
                <div className="flex items-start gap-2 rounded-md border border-emerald-500/40 bg-emerald-500/15 p-3 text-emerald-200">
                  <CheckCircleIcon
                    className="mt-0.5 size-4 shrink-0 text-emerald-400"
                    weight="fill"
                  />
                  <div className="space-y-0.5">
                    <div className="font-semibold">
                      Đã đóng và push tag <code>{releaseResult.tag_name}</code>
                    </div>
                    <div className="text-[11px] opacity-90">
                      Neo tại <code>{releaseResult.target_branch}</code> @{' '}
                      <code>{releaseResult.head_oid.slice(0, 7)}</code> trên{' '}
                      <code>{releaseResult.remote_name}</code>
                      {releaseResult.pushed_target_branch
                        ? ` (đã push ${releaseResult.target_branch} trước đó).`
                        : '.'}
                    </div>
                  </div>
                </div>
              )}
            </div>
          ) : null}

          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => modal.hide()}
              disabled={isSubmitting}
            >
              {releaseResult ? 'Xong' : 'Huỷ'}
            </Button>
            {!releaseResult && (
              <Button disabled={!canSubmit} onClick={handleSubmit}>
                {isSubmitting && (
                  <SpinnerIcon className="mr-1.5 size-3.5 animate-spin" />
                )}
                {preflight && preflight.commits_ahead > 0 && pushTargetBranch
                  ? `Push ${preflight.target_branch} & Đóng tag ${trimmedTag || ''}`
                  : `Đóng & Push tag ${trimmedTag || ''}`}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }
);

export const ReleaseTagDialog = defineModal<ReleaseTagDialogProps, void>(
  ReleaseTagDialogImpl
);
