import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { IconServer } from '../icons';
import type { CopyState } from '../types';
import { Place } from './RunCards';

const DAY = 86_400_000;
const at = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const show = (state: CopyState, when: string | null, headAt: string | null = when, done?: string) => {
  const { container } = render(<ul><Place Type={IconServer} label="Хмара" at={when} state={state} staleHours={30} headAt={headAt} done={done} /></ul>);
  return { look: container.querySelector('li')!.className, text: container.querySelector('.place-state')!.textContent };
};

describe('Place', () => {
  afterEach(cleanup);

  it('стара копія з часом у заголовку — «копія є»', () => {
    expect(show('ok', at(9))).toEqual({ look: 'place place-fresh', text: 'копія є' });
  });

  it('стара копія з іншим часом сіра, з датою й віком', () => {
    const { look, text } = show('ok', at(9), at(1));
    expect(look).toBe('place place-old');
    expect(text).toMatch(/9 дн.* тому/);
  });

  it('зауваження не виглядає здоровим', () => {
    expect(show('warning', at(0.1))).toEqual({ look: 'place place-warn', text: 'копія є, є зауваження' });
  });

  it.each([['unknown', at(0.1), 'place-old'], ['failed', at(0.1), 'place-bad'], ['off', at(0.1), 'place-none'], ['ok', null, 'place-none']] as const)('%s (%s) не зелене', (state, when, look) => {
    expect(show(state, when).look).toBe(`place ${look}`);
  });

  it('аркуш «Аварія» не стверджує, що файл досі є', () => {
    expect(show('ok', at(9), undefined, 'передано').text).toBe('передано');
  });
});
