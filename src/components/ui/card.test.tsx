import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { cn as localCn } from '@/lib/utils';

import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';

describe('Card', () => {
  it('renders children and merges a custom className', () => {
    render(
      <Card className="w-full" data-testid="card">
        <CardHeader>
          <CardTitle>제목</CardTitle>
          <CardDescription>설명</CardDescription>
        </CardHeader>
        <CardContent>본문</CardContent>
        <CardFooter>푸터</CardFooter>
      </Card>,
    );

    const card = screen.getByTestId('card');
    expect(card.className).toContain('w-full');
    expect(card.className).toContain('rounded-card');
    // Foundation v1: 카드는 테두리·그림자 없음.
    expect(card.className).not.toMatch(/\bborder\b|shadow/);
    expect(screen.getByText('제목')).toBeInTheDocument();
    expect(screen.getByText('설명')).toBeInTheDocument();
    expect(screen.getByText('본문')).toBeInTheDocument();
    expect(screen.getByText('푸터')).toBeInTheDocument();
  });

  it('keeps the existing feature-page padding classes', () => {
    render(<CardContent className="p-6 sm:p-8" data-testid="content" />);
    expect(screen.getByTestId('content').className).toBe(localCn('p-5 pt-0', 'p-6 sm:p-8'));
  });

  it('renders an inset variant with the inset radius', () => {
    render(<Card inset data-testid="inset" />);
    const card = screen.getByTestId('inset');
    expect(card.className).toContain('rounded-inset');
    expect(card.className).toContain('bg-inset');
  });

  // 계약 고정: 이전 로컬 Card(d8ecbd0c)의 data-slot과 기본 클래스.
  it('locks the data-slot contract for every part', () => {
    render(
      <Card data-testid="card">
        <CardHeader data-testid="header">
          <CardTitle data-testid="title">제목</CardTitle>
          <CardDescription data-testid="description">설명</CardDescription>
        </CardHeader>
        <CardContent data-testid="content">본문</CardContent>
        <CardFooter data-testid="footer">푸터</CardFooter>
      </Card>,
    );

    expect(screen.getByTestId('card')).toHaveAttribute('data-slot', 'card');
    expect(screen.getByTestId('header')).toHaveAttribute('data-slot', 'card-header');
    expect(screen.getByTestId('title')).toHaveAttribute('data-slot', 'card-title');
    expect(screen.getByTestId('description')).toHaveAttribute('data-slot', 'card-description');
    expect(screen.getByTestId('content')).toHaveAttribute('data-slot', 'card-content');
    expect(screen.getByTestId('footer')).toHaveAttribute('data-slot', 'card-footer');
  });

  it('keeps the default surface classes of the previous Card', () => {
    render(<Card data-testid="card" />);
    const card = screen.getByTestId('card');
    expect(card).toHaveClass('bg-card', 'text-card-foreground', 'rounded-card');
    expect(card).not.toHaveClass('bg-inset', 'rounded-inset');
  });

  it('keeps the previous inset surface classes, including text-card-foreground', () => {
    render(<Card inset data-testid="inset" />);
    const card = screen.getByTestId('inset');
    expect(card).toHaveClass('bg-inset', 'text-card-foreground', 'rounded-inset');
    expect(card).not.toHaveClass('bg-card', 'rounded-card');
  });

  it('keeps the previous header, title, description, content and footer classes', () => {
    render(
      <Card>
        <CardHeader data-testid="header" />
        <CardTitle data-testid="title" />
        <CardDescription data-testid="description" />
        <CardContent data-testid="content" />
        <CardFooter data-testid="footer" />
      </Card>,
    );
    expect(screen.getByTestId('header')).toHaveClass(
      'flex',
      'flex-col',
      'gap-[var(--layout-item-gap,6px)]',
      'p-[var(--layout-card-padding,20px)]',
    );
    expect(screen.getByTestId('title')).toHaveClass('type-content-title');
    expect(screen.getByTestId('description')).toHaveClass('type-supporting', 'text-text-secondary');
    expect(screen.getByTestId('content')).toHaveClass(
      'p-[var(--layout-card-padding,20px)]',
      'pt-0',
    );
    expect(screen.getByTestId('footer')).toHaveClass(
      'flex',
      'items-center',
      'p-[var(--layout-card-padding,20px)]',
      'pt-0',
    );
  });
});
