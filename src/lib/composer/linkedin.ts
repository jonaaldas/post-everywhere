export const MAX_LINKEDIN_TEXT = 3000;
export const MAX_LINKEDIN_IMAGES = 20;
// Leave room for text and multipart headers below Vercel's default body limit.
export const MAX_COMPOSER_IMAGE_BYTES = 4 * 1024 * 1024;

type ImageFile = Pick<File, 'type' | 'size'>;

export function validateLinkedInImages(files: readonly ImageFile[]): string | null {
  if (files.length > MAX_LINKEDIN_IMAGES) return 'Choose up to 20 images.';
  if (files.some((file) => !['image/jpeg', 'image/png', 'image/gif'].includes(file.type))) {
    return 'Choose JPG, PNG, or GIF images.';
  }
  if (files.some((file) => file.size === 0)) return 'Images must not be empty.';
  if (files.reduce((total, file) => total + file.size, 0) > MAX_COMPOSER_IMAGE_BYTES) {
    return 'Images must total 4 MiB or less. Try smaller files.';
  }
  return null;
}

export function validateLinkedInDraft(text: string, files: readonly ImageFile[]): string | null {
  if (!text.trim()) return 'Write some text for your post.';
  if (text.length > MAX_LINKEDIN_TEXT) return 'Keep your post within 3,000 characters.';
  return validateLinkedInImages(files);
}

export function linkedInPostForm(text: string, files: readonly File[]): FormData {
  const data = new FormData();
  data.set('text', text);
  for (const file of files) data.append('images', file, file.name);
  return data;
}
