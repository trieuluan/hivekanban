import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';

type Rule = {
  id: string;
  expires?: number;
  project: string;
  code: string;
  scope: 'decision' | 'project' | 'session' | 'issue';
  target: string;
  decision: string;
  recipe: Record<string, unknown>;
};
async function request(id?: string) {
  const response = await fetch(
    '/api/captain-policy/inspections',
    id
      ? {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(id),
        }
      : { cache: 'no-store' }
  );
  const result = await response.json();
  if (!response.ok || !result.success)
    throw new Error(result.message || 'Inspection rules unavailable');
  return result.data;
}

export function CaptainInspectionRules({ vi }: { vi: boolean }) {
  const client = useQueryClient();
  const key = ['captain-inspection-rules'];
  const rules = useQuery<Rule[]>({
    queryKey: key,
    queryFn: () => request(),
    retry: false,
    networkMode: 'always',
  });
  const revoke = useMutation({
    mutationFn: (id: string) => request(id),
    networkMode: 'always',
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
  const names = vi
    ? {
        decision: 'Quyết định',
        project: 'Dự án',
        session: 'Phiên',
        issue: 'Thẻ',
      }
    : {
        decision: 'Decision',
        project: 'Project',
        session: 'Session',
        issue: 'Card',
      };
  return (
    <section className="space-y-2 rounded-xl border border-border bg-secondary p-4 text-xs">
      <h3 className="font-semibold text-high">
        {vi
          ? 'Quyền kiểm tra local theo dự án'
          : 'Local inspection permissions by project'}
      </h3>
      <p className="text-low">
        {vi
          ? 'Lưu quyền trong Yêu cầu thực thi khi chọn đích kiểm tra. Quyền đọc cấu trúc áp dụng cho đúng bảng và cặp container. Các quy tắc khác cần quyết định mới trùng mã và phạm vi. Thu hồi có hiệu lực ngay cho lượt chưa bắt đầu.'
          : 'Save a rule when choosing inspection targets in Execution requests. Schema grants cover the listed tables and container pair. Other rules require a new approval with matching code and scope. Revocation applies immediately to checks that have not started.'}
      </p>
      {rules.data?.length === 0 && (
        <p>{vi ? 'Chưa lưu quyền nào.' : 'No saved rules.'}</p>
      )}
      {(rules.isError || revoke.isError) && (
        <button
          type="button"
          className="text-warning"
          onClick={() => {
            revoke.reset();
            void rules.refetch();
          }}
        >
          {vi ? 'Không cập nhật được. Tải lại' : 'Update failed. Refresh'}
        </button>
      )}
      {rules.data?.map((r) => (
        <details key={r.id} className="border-t border-border pt-2">
          <summary className="cursor-pointer break-words">
            {r.project} · {names[r.scope]} {r.target.slice(0, 8)} · {r.code}
            {r.expires && (
              <>
                {' '}
                · {vi ? 'Hết hạn' : 'Expires'}{' '}
                {new Date(r.expires * 1000).toLocaleString()}
              </>
            )}
          </summary>
          <p className="my-2 break-words">{r.decision}</p>
          <pre className="whitespace-pre-wrap break-all">
            {JSON.stringify(r.recipe, null, 2)}
          </pre>
          <button
            type="button"
            className="mt-2 rounded-md border border-border px-3 py-1 text-warning"
            disabled={revoke.isPending}
            onClick={() => revoke.mutate(r.id)}
          >
            {vi ? 'Thu hồi quyền kiểm tra' : 'Revoke inspection rule'}
          </button>
        </details>
      ))}
    </section>
  );
}
