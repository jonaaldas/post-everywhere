<script setup lang="ts">
definePageMeta({ middleware: 'auth' })

import { ArrowLeft, Check, ImagePlus, Linkedin, Send, X } from 'lucide-vue-next'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { api } from '@/composables/useApi'
import {
  linkedInPostForm, MAX_LINKEDIN_TEXT, validateLinkedInDraft, validateLinkedInImages,
} from '@/src/lib/composer/linkedin'

interface Connection { platform: string; connected: boolean; username: string | null }
interface SelectedImage { id: number; file: File; preview: string }

const { data: connections, isLoading, error: connectionError, refetch } = useQuery({
  key: ['social-connections'],
  query: () => api<Connection[]>('/social/connections'),
})
const connection = computed(() => connections.value?.find((item) => item.platform === 'linkedin'))
const text = ref('')
const images = ref<SelectedImage[]>([])
const fileInput = ref<HTMLInputElement>()
const imageError = ref('')
const publishError = ref('')
const showReview = ref(false)
const publishing = ref(false)
const published = ref(false)
let nextImageId = 0

const draftError = computed(() => validateLinkedInDraft(text.value, images.value.map((image) => image.file)))
const canReview = computed(() => connection.value?.connected && !isLoading.value && !connectionError.value && !draftError.value && !publishing.value)

function addImages(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (!files.length) return
  const error = validateLinkedInImages([...images.value.map((image) => image.file), ...files])
  imageError.value = error ?? ''
  if (error) return
  for (const file of files) {
    images.value.push({ id: ++nextImageId, file, preview: URL.createObjectURL(file) })
  }
}

function removeImage(id: number) {
  const image = images.value.find((item) => item.id === id)
  if (image) URL.revokeObjectURL(image.preview)
  images.value = images.value.filter((item) => item.id !== id)
  imageError.value = ''
}

function clearImages() {
  for (const image of images.value) URL.revokeObjectURL(image.preview)
  images.value = []
}
onBeforeUnmount(clearImages)

function review() {
  if (canReview.value) showReview.value = true
}

async function publish() {
  if (!showReview.value || !canReview.value) return
  publishing.value = true
  showReview.value = false
  publishError.value = ''
  try {
    await api('/linkedin/posts', {
      method: 'POST', body: linkedInPostForm(text.value, images.value.map((image) => image.file)), retry: 0,
    })
    published.value = true
    clearImages()
  } catch (error) {
    const response = error as { status?: number; data?: { error?: string } }
    publishError.value = response.status === 401
      ? 'Your session or LinkedIn authorization has expired. Sign in again or reconnect LinkedIn in Settings.'
      : response.data?.error ?? 'Publication could not be confirmed. Check LinkedIn before trying again to avoid a duplicate post.'
  } finally {
    publishing.value = false
  }
}

function startAnotherPost() {
  text.value = ''
  imageError.value = ''
  publishError.value = ''
  published.value = false
}
</script>

<template>
  <div class="space-y-6">
    <Button as-child variant="ghost" size="sm">
      <NuxtLink to="/"><ArrowLeft class="mr-1.5 size-4" />Back to posts</NuxtLink>
    </Button>
    <div>
      <h1 class="text-3xl font-semibold tracking-tight">Create post</h1>
      <p class="mt-2 text-sm text-muted-foreground">Write a LinkedIn post with text and images.</p>
    </div>

    <Card v-if="published" class="border-border/70 bg-card/85" role="status">
      <CardHeader>
        <CardTitle class="flex items-center gap-2"><Check class="size-5" />Post published</CardTitle>
        <CardDescription>Your post was published to LinkedIn.</CardDescription>
      </CardHeader>
      <CardContent><Button @click="startAnotherPost">Create another post</Button></CardContent>
    </Card>

    <div v-else class="grid items-start gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
      <Card class="min-w-0 border-border/70 bg-card/85">
        <CardHeader>
          <CardTitle class="flex items-center gap-2 text-xl"><Linkedin class="size-5" />LinkedIn</CardTitle>
          <p v-if="isLoading" class="text-sm text-muted-foreground" role="status">Checking LinkedIn connection…</p>
          <div v-else-if="connectionError" class="space-y-2" role="alert">
            <p class="text-sm">Could not check your LinkedIn connection.</p>
            <Button variant="outline" size="sm" @click="refetch()">Retry connection check</Button>
          </div>
          <div v-else-if="connection?.connected" class="flex flex-wrap items-center gap-2 text-sm">
            <Badge variant="secondary"><Check class="mr-1 size-3" />Connected</Badge>
            <span>{{ connection.username || 'Your LinkedIn account' }}</span>
          </div>
          <div v-else class="space-y-2" role="status">
            <p class="text-sm text-muted-foreground">Connect LinkedIn in Settings before publishing.</p>
            <Button as-child variant="outline" size="sm"><NuxtLink to="/settings">Connect LinkedIn in Settings</NuxtLink></Button>
          </div>
        </CardHeader>
        <CardContent>
          <form class="space-y-5" @submit.prevent="review">
            <div class="space-y-2">
              <label for="post-text" class="text-sm font-medium">Post text</label>
              <Textarea id="post-text" v-model="text" :maxlength="MAX_LINKEDIN_TEXT" :disabled="publishing" placeholder="What would you like to share?" class="min-h-52" aria-describedby="post-text-count" />
              <p id="post-text-count" class="text-right text-xs text-muted-foreground">{{ text.length }} / {{ MAX_LINKEDIN_TEXT }}</p>
            </div>

            <div class="space-y-3">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="text-sm font-medium">Images <span class="font-normal text-muted-foreground">(optional)</span></span>
                <Button type="button" variant="outline" size="sm" :disabled="publishing" @click="fileInput?.click()"><ImagePlus class="mr-1.5 size-4" />Add images</Button>
                <input ref="fileInput" type="file" multiple accept="image/jpeg,image/png,image/gif" aria-label="Choose images" class="sr-only" :disabled="publishing" @change="addImages" />
              </div>
              <p class="text-xs text-muted-foreground">JPG, PNG, or GIF. Up to 20 images, 4 MiB total.</p>
              <p v-if="imageError" class="text-sm text-destructive" role="alert">{{ imageError }}</p>
              <ul v-if="images.length" class="space-y-2" aria-label="Selected images">
                <li v-for="(image, index) in images" :key="image.id" class="flex items-center gap-3 rounded-lg border border-border/70 p-2">
                  <img :src="image.preview" :alt="image.file.name" class="size-12 rounded object-cover" />
                  <span class="min-w-0 flex-1 truncate text-sm">{{ index + 1 }}. {{ image.file.name }}</span>
                  <Button type="button" variant="ghost" size="icon" :aria-label="`Remove ${image.file.name}`" :disabled="publishing" @click="removeImage(image.id)"><X class="size-4" /></Button>
                </li>
              </ul>
            </div>

            <div v-if="publishError" class="space-y-2 rounded-lg border border-destructive/40 p-3" role="alert">
              <p class="text-sm text-destructive">{{ publishError }}</p>
              <NuxtLink to="/settings" class="text-sm font-medium underline">Account settings</NuxtLink>
            </div>
            <Button type="submit" :disabled="!canReview" class="w-full sm:w-auto"><Send class="mr-1.5 size-4" />{{ publishing ? 'Publishing…' : 'Review post' }}</Button>
            <p class="text-xs text-muted-foreground">You’ll confirm before anything is published.</p>
          </form>
        </CardContent>
      </Card>

      <Card class="min-w-0 border-border/70 bg-card/85">
        <CardHeader><CardTitle class="text-lg">Preview</CardTitle><CardDescription>Your text and images, in posting order.</CardDescription></CardHeader>
        <CardContent class="space-y-4">
          <p class="whitespace-pre-wrap break-words text-sm" data-testid="post-preview">{{ text || 'Your post will appear here.' }}</p>
          <div v-if="images.length" class="grid grid-cols-2 gap-2" aria-label="Image preview">
            <img v-for="image in images" :key="image.id" :src="image.preview" :alt="image.file.name" class="aspect-square w-full rounded-lg object-cover" />
          </div>
        </CardContent>
      </Card>
    </div>

    <Dialog v-model:open="showReview">
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Publish to LinkedIn?</DialogTitle>
          <DialogDescription>This will publish immediately to {{ connection?.username || 'your LinkedIn account' }}. Your post will be public.</DialogDescription>
        </DialogHeader>
        <p class="max-h-60 overflow-auto whitespace-pre-wrap break-words text-sm">{{ text }}</p>
        <p class="text-sm text-muted-foreground">{{ images.length }} {{ images.length === 1 ? 'image' : 'images' }}</p>
        <DialogFooter>
          <Button variant="outline" @click="showReview = false">Keep editing</Button>
          <Button :disabled="!canReview" @click="publish">Publish to LinkedIn</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </div>
</template>
