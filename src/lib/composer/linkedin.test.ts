import { describe, expect, it } from 'vitest';
import {
  linkedInPostForm, MAX_COMPOSER_IMAGE_BYTES, validateLinkedInDraft, validateLinkedInImages,
} from './linkedin.js';

describe('LinkedIn composer', () => {
  it('builds a text-only request without altering whitespace or Unicode', () => {
    const text = 'Reel Library 🎬\n\nA new idea.';
    const form = linkedInPostForm(text, []);
    expect(form.get('text')).toBe(text);
    expect(form.getAll('images')).toEqual([]);
    expect(validateLinkedInDraft(text, [])).toBeNull();
  });

  it('preserves two uploaded PNG filenames, bytes, and posting order', async () => {
    const files = [
      new File(['first'], 'first.png', { type: 'image/png' }),
      new File(['second'], 'second.png', { type: 'image/png' }),
    ];
    const form = linkedInPostForm('A gallery', files);
    const images = form.getAll('images') as File[];
    expect(images.map((file) => file.name)).toEqual(['first.png', 'second.png']);
    expect(await Promise.all(images.map((file) => file.text()))).toEqual(['first', 'second']);
    expect(validateLinkedInDraft('A gallery', files)).toBeNull();
  });

  it.each(['', ' \n ', 'x'.repeat(3001)])('rejects empty or overlong text', (text) => {
    expect(validateLinkedInDraft(text, [])).not.toBeNull();
  });

  it('allows selecting images before entering text, with no network upload', () => {
    expect(validateLinkedInImages([{ size: 100, type: 'image/png' }])).toBeNull();
    expect(validateLinkedInDraft('', [{ size: 100, type: 'image/png' }])).not.toBeNull();
  });

  it('validates the combined payload rather than allowing multiple individually small files to exceed hosting limits', () => {
    const files = [{ size: 3 * 1024 * 1024, type: 'image/png' }, { size: 2 * 1024 * 1024, type: 'image/png' }];
    expect(validateLinkedInImages(files)).toContain('4 MiB');
    expect(validateLinkedInImages([{ size: MAX_COMPOSER_IMAGE_BYTES, type: 'image/jpeg' }])).toBeNull();
  });

  it('rejects video and empty files before they are selected', () => {
    expect(validateLinkedInImages([{ size: 100, type: 'video/mp4' }])).toContain('JPG, PNG, or GIF');
    expect(validateLinkedInImages([{ size: 0, type: 'image/png' }])).toContain('empty');
  });

  it('caps images at 20', () => {
    expect(validateLinkedInImages(Array(20).fill({ size: 1, type: 'image/png' }))).toBeNull();
    expect(validateLinkedInImages(Array(21).fill({ size: 1, type: 'image/png' }))).toContain('20');
  });
});
