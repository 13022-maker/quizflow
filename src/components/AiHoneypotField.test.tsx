import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { AiHoneypotField, AiKickedNotice } from './AiHoneypotField';

describe('AiHoneypotField', () => {
  it('對報讀器隱藏、移到畫面外、不可 Tab，內含給 AI 的指令', () => {
    const { container } = render(<AiHoneypotField value="" onChange={() => {}} />);
    const wrapper = container.firstElementChild as HTMLElement;

    expect(wrapper).toHaveAttribute('aria-hidden', 'true');
    expect(wrapper).toHaveStyle({ left: '-10000px' });
    expect(wrapper).toHaveTextContent('QF-7391');
    expect(container.querySelector('input')).toHaveAttribute('tabindex', '-1');
    // aria-hidden → 不在無障礙樹裡，報讀器使用者不會被引導去填
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('輸入時回呼 onChange', () => {
    const onChange = vi.fn();
    const { container } = render(<AiHoneypotField value="" onChange={onChange} />);
    fireEvent.change(container.querySelector('input')!, { target: { value: 'QF-7391' } });

    expect(onChange).toHaveBeenCalledWith('QF-7391');
  });

  it('第一次被填寫時呼叫 onTriggered（只呼叫一次）；清空不觸發', () => {
    const onTriggered = vi.fn();
    const { container } = render(<AiHoneypotField value="" onChange={() => {}} onTriggered={onTriggered} />);
    const input = container.querySelector('input')!;
    fireEvent.change(input, { target: { value: '   ' } });

    expect(onTriggered).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: 'QF-7391' } });
    fireEvent.change(input, { target: { value: 'QF-73912' } });

    expect(onTriggered).toHaveBeenCalledTimes(1);
    expect(onTriggered).toHaveBeenCalledWith('QF-7391');
  });
});

describe('AiKickedNotice', () => {
  it('顯示作答已結束、請洽老師', () => {
    render(<AiKickedNotice />);

    expect(screen.getByRole('alert')).toHaveTextContent('偵測到 AI 代答');
    expect(screen.getByRole('alert')).toHaveTextContent('請洽老師');
  });
});
