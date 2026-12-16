/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KanbanCardContent } from './KanbanCardContent';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

afterEach(cleanup);

describe('KanbanCardContent', () => {
  it('keeps the sub-issue toggle accessible without activating the card', () => {
    const toggle = vi.fn();
    const cardClick = vi.fn();
    render(
      <div onClick={cardClick}>
        <KanbanCardContent
          displayId="TEST-1"
          title="Parent"
          priority="high"
          tags={[]}
          statusName="Todo"
          subIssueCount={2}
          isSubIssuesExpanded={false}
          onToggleSubIssues={toggle}
        />
      </div>
    );
    const button = screen.getByRole('button', {
      name: 'kanban.subIssuesCount',
    });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(button);
    expect(toggle).toHaveBeenCalledOnce();
    expect(cardClick).not.toHaveBeenCalled();
  });

  it('shows urgent sub-issue badge and isolates parent breadcrumb and relationship clicks', () => {
    const cardClick = vi.fn();
    const parentClick = vi.fn();
    const relClick = vi.fn();

    render(
      <div onClick={cardClick}>
        <KanbanCardContent
          displayId="BOTT-133"
          title="Child task"
          priority="high"
          tags={[]}
          statusName="In Progress"
          isSubIssue
          parentIssue={{
            displayId: 'BOTT-132',
            title: 'Parent task',
            onClick: parentClick,
          }}
          relationships={[
            {
              relationshipId: 'rel-1',
              relatedIssueId: 'issue-16',
              displayType: 'blocked_by',
              relatedIssueDisplayId: 'BOTT-16',
              relatedIssueStatusName: 'Todo',
              isResolved: false,
            },
          ]}
          onRelationshipClick={relClick}
          originLinks={<span>Nghiệm thu từ BOTT-128</span>}
          subIssueCount={1}
          subIssueSummary={{
            doneCount: 0,
            runningCount: 0,
            reviewCount: 0,
            urgentCount: 1,
            segments: ['urgent'],
          }}
          isSubIssuesExpanded={false}
          onToggleSubIssues={vi.fn()}
        />
      </div>
    );

    expect(screen.getByText('1 chờ duyệt')).toBeTruthy();
    expect(screen.queryByTestId('sub-issue-segments')).toBeNull();

    const originEl = screen.getByText('Nghiệm thu từ BOTT-128');
    const toggleBtn = screen.getByRole('button', {
      name: 'kanban.subIssuesCount',
    });
    expect(
      originEl.compareDocumentPosition(toggleBtn) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();

    fireEvent.click(
      screen.getByRole('button', { name: /kanban\.subIssueIndicator BOTT-132/ })
    );
    expect(parentClick).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole('button', { name: 'Chờ BOTT-16 · Todo' }));
    expect(relClick).toHaveBeenCalledWith('issue-16');

    expect(cardClick).not.toHaveBeenCalled();
  });

  it('renders segmented capsules when there are at least 2 sub-issues', () => {
    render(
      <KanbanCardContent
        displayId="BOTT-128"
        title="Parent with two children"
        priority="high"
        tags={[]}
        statusName="In Review"
        subIssueCount={2}
        subIssueSummary={{
          doneCount: 1,
          runningCount: 1,
          reviewCount: 0,
          urgentCount: 0,
          segments: ['done', 'running'],
        }}
        isSubIssuesExpanded={false}
        onToggleSubIssues={vi.fn()}
      />
    );
    expect(screen.getByTestId('sub-issue-segments')).toBeTruthy();
  });

  it('hides token telemetry when 24h usage is zero', () => {
    render(
      <KanbanCardContent
        displayId="BOTT-136"
        title="Unused card"
        priority="low"
        tags={[]}
        statusName="Todo"
        tokenUsage={{
          crewUsedTokens: 0,
          cardUsedTokens: 0,
          crewLimitTokens: 500_000,
          cardLimitTokens: 1_000_000,
        }}
      />
    );
    expect(screen.queryByText(/24h/)).toBeNull();
    expect(screen.queryByText('tokenUsage.cardCrew')).toBeNull();
  });

  it('renders a compact pill without progress bar when limits are unlimited', () => {
    const onTokenClick = vi.fn();
    const onCardClick = vi.fn();
    render(
      <div onClick={onCardClick}>
        <KanbanCardContent
          displayId="BOTT-135"
          title="Unlimited card"
          priority="medium"
          tags={[]}
          statusName="In Progress"
          tokenUsage={{
            crewUsedTokens: 77_705,
            cardUsedTokens: 77_705,
            crewLimitTokens: 0,
            cardLimitTokens: 0,
            windowLabel: '24h',
            onClick: onTokenClick,
          }}
        />
      </div>
    );
    const pill = screen.getByText('24h: 77,7K');
    expect(pill).toBeTruthy();
    fireEvent.click(pill);
    expect(onTokenClick).toHaveBeenCalledOnce();
    expect(onCardClick).not.toHaveBeenCalled();
  });

  it('renders limited and partial-limit token bars cleanly', () => {
    render(
      <KanbanCardContent
        displayId="BOTT-135"
        title="Limited card"
        priority="high"
        tags={[]}
        statusName="In Progress"
        tokenUsage={{
          crewUsedTokens: 77_705,
          cardUsedTokens: 96_100,
          crewLimitTokens: 500_000,
          cardLimitTokens: 0,
          crewLabel: 'Crew',
          totalLabel: 'Tổng',
        }}
      />
    );
    expect(screen.getByText('77,7K / 500K (16%)')).toBeTruthy();
    expect(screen.getByText('96,1K')).toBeTruthy();
  });
});
