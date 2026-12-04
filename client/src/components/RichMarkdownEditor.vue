<script setup>
// One editor for everything people write in the house: the room composer, the constitution, the
// memory forms. It shows rich text and stores Markdown, always. `v-model` is a Markdown string; the
// rich document lives only inside this component (see lib/markdown-editor.js for the two-way bridge).
import { computed, nextTick, onBeforeUnmount, reactive, ref, watch } from 'vue';
import { Editor, EditorContent } from '@tiptap/vue-3';
import StarterKit from '@tiptap/starter-kit';
import Mention from '@tiptap/extension-mention';
import { Placeholder } from '@tiptap/extensions';
import { mentionSuggestions } from '@shared/lib/mentions.js';
import {
  docToMarkdown,
  markdownToEditorHtml,
  normalizeLinkHref,
  pastedWebAddress,
  shouldReadPasteAsMarkdown,
} from '../lib/markdown-editor.js';
import { signatureIndex } from '../lib/signature.js';
import AppIcon from './AppIcon.vue';
import InhabitantMark from './InhabitantMark.vue';

const props = defineProps({
  modelValue: { type: String, default: '' },
  // 'composer': a chat box that grows, sends on Enter, takes @mentions and pasted files.
  // 'document': a reading sheet for long writing, with headings and a Markdown source view.
  mode: { type: String, default: 'composer' },
  placeholder: { type: String, default: '' },
  ariaLabel: { type: String, default: 'Write' },
  inputId: { type: String, default: '' },
  inhabitants: { type: Array, default: () => [] },
  viewerId: { type: String, default: null },
  formatting: { type: Boolean, default: true },
  mentions: { type: Boolean, default: null },
  disabled: { type: Boolean, default: false },
  rows: { type: Number, default: 12 },
});
const emit = defineEmits(['update:modelValue', 'submit', 'files']);

const isComposer = computed(() => props.mode === 'composer');
const mentionsOn = computed(() => (props.mentions === null ? isComposer.value : props.mentions));

const sourceMode = ref(false);
let lastEmitted = props.modelValue;

function finePointer() {
  return typeof window !== 'undefined' && window.matchMedia?.('(pointer: fine)').matches;
}

// ---------------------------------------------------------------------------
// @mention menu: typing "@" (or the toolbar's @) offers the group words, then AIs, then people
// ---------------------------------------------------------------------------

const menu = reactive({ open: false, items: [], index: 0, x: 0, y: 0, below: false, command: null });

function placeMenu(props_) {
  menu.items = props_.items ?? [];
  menu.command = props_.command;
  menu.index = Math.min(menu.index, Math.max(0, menu.items.length - 1));
  menu.open = menu.items.length > 0;
  const rect = props_.clientRect?.();
  if (rect) {
    const width = 288;
    menu.x = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    menu.below = rect.top < 260;
    menu.y = menu.below ? rect.bottom + 6 : window.innerHeight - rect.top + 6;
  }
}

function closeMenu() {
  menu.open = false;
  menu.items = [];
  menu.index = 0;
}

function chooseMention(item) {
  if (!item || !menu.command) return;
  menu.command({
    id: item.id,
    label: item.label,
    sig: item.kind === 'group' ? null : signatureIndex({ id: item.id }),
  });
  closeMenu();
}

function inhabitantFor(item) {
  return props.inhabitants.find((i) => i.id === item.id) ?? null;
}

// The house's own pill: a name in the inhabitant's hue. Serialises to plain `@Name`.
const MentionPill = Mention.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      sig: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-sig'),
        renderHTML: (attrs) =>
          attrs.sig ? { 'data-sig': String(attrs.sig), style: `--sig: var(--sig-${attrs.sig})` } : {},
      },
    };
  },
});

const mentionExtension = MentionPill.configure({
  HTMLAttributes: { class: 'mention-pill' },
  deleteTriggerWithBackspace: true,
  suggestion: {
    char: '@',
    items: ({ query }) => mentionSuggestions(props.inhabitants, query, { excludeId: props.viewerId }),
    render: () => ({
      onStart: (p) => {
        menu.index = 0;
        placeMenu(p);
      },
      onUpdate: (p) => placeMenu(p),
      onKeyDown: ({ event }) => {
        if (!menu.open) return false;
        if (event.key === 'ArrowDown') {
          menu.index = (menu.index + 1) % menu.items.length;
          return true;
        }
        if (event.key === 'ArrowUp') {
          menu.index = (menu.index - 1 + menu.items.length) % menu.items.length;
          return true;
        }
        if (event.key === 'Enter' || event.key === 'Tab') {
          chooseMention(menu.items[menu.index]);
          return true;
        }
        if (event.key === 'Escape') {
          closeMenu();
          return true;
        }
        return false;
      },
      onExit: closeMenu,
    }),
  },
});

// ---------------------------------------------------------------------------
// The editor
// ---------------------------------------------------------------------------

function loadHtml(markdown) {
  return markdownToEditorHtml(markdown, { mentions: props.inhabitants });
}

function emitMarkdown() {
  const md = docToMarkdown(editor.getJSON());
  lastEmitted = md;
  emit('update:modelValue', md);
}

function blockIs(...names) {
  return names.some((n) => editor.isActive(n));
}

function onKeydown(view, event) {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    openLink();
    return true;
  }
  if (!isComposer.value || event.key !== 'Enter' || event.isComposing) return false;
  if (menu.open) return false; // the @ menu takes Enter to choose
  if (event.ctrlKey || event.metaKey) {
    event.preventDefault();
    emit('submit');
    return true;
  }
  if (event.shiftKey) return false; // a line break, as everywhere
  // Plain Enter sends on a device with a hardware keyboard. Touch keyboards keep Enter as a new line,
  // and inside a list or a code block Enter does what it does there.
  if (!finePointer() || blockIs('bulletList', 'orderedList', 'codeBlock')) return false;
  event.preventDefault();
  emit('submit');
  return true;
}

function onPaste(view, event) {
  const data = event.clipboardData;
  if (!data) return false; // our own pasteHTML below arrives without one
  const text = data.getData('text/plain');
  const files = Array.from(data.files || []);

  // A screenshot or a copied file: no words came with it, so it is an attachment
  if (isComposer.value && files.length && !text.trim()) {
    event.preventDefault();
    emit('files', files);
    return true;
  }
  if (!text || editor.isActive('codeBlock')) return false;

  // An address pasted over selected words makes them a link
  const address = pastedWebAddress(text);
  if (address && !view.state.selection.empty) {
    event.preventDefault();
    editor.chain().focus().setLink({ href: address }).run();
    return true;
  }

  // Plain text, or text from a code editor, is read as Markdown: headings, lists and links arrive formatted
  if (shouldReadPasteAsMarkdown(data.types, text)) {
    event.preventDefault();
    view.pasteHTML(loadHtml(text));
    return true;
  }
  return false;
}

function onDrop(view, event, slice, moved) {
  if (moved || !isComposer.value) return false;
  const files = Array.from(event.dataTransfer?.files || []);
  if (!files.length) return false;
  event.preventDefault();
  emit('files', files);
  return true;
}

const editor = new Editor({
  content: loadHtml(props.modelValue),
  editable: !props.disabled,
  extensions: [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      underline: false, // Markdown has no underline
      link: {
        openOnClick: false,
        autolink: true,
        linkOnPaste: false, // pasting an address over words is handled above
        defaultProtocol: 'https',
        HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' },
      },
    }),
    Placeholder.configure({
      placeholder: () => props.placeholder,
      emptyEditorClass: 'is-editor-empty',
    }),
    ...(mentionsOn.value ? [mentionExtension] : []),
  ],
  editorProps: {
    attributes: {
      ...(props.inputId ? { id: props.inputId } : {}),
      role: 'textbox',
      'aria-multiline': 'true',
      'aria-label': props.ariaLabel,
      spellcheck: 'true',
    },
    handleKeyDown: onKeydown,
    handlePaste: onPaste,
    handleDrop: onDrop,
  },
  onUpdate: emitMarkdown,
});

// A parent that replaces the text (a cleared composer, a starter handed over) is mirrored in; our own
// edits come back through here equal to what we just sent, and are ignored.
watch(
  () => props.modelValue,
  (value) => {
    if (value === lastEmitted) return;
    lastEmitted = value;
    if (!sourceMode.value) editor.commands.setContent(loadHtml(value), { emitUpdate: false });
  }
);

watch(
  () => props.disabled,
  (off) => editor.setEditable(!off)
);

// The placeholder is read when the editor draws; a new one needs a nudge
watch(
  () => props.placeholder,
  () => editor.view.dispatch(editor.state.tr)
);

onBeforeUnmount(() => editor.destroy());

// ---------------------------------------------------------------------------
// Toolbar
// ---------------------------------------------------------------------------

const composerTools = [
  { id: 'bold', icon: 'bold', label: 'Bold', hint: 'Ctrl+B', mark: 'bold', run: () => editor.chain().focus().toggleBold().run() },
  { id: 'italic', icon: 'italic', label: 'Italic', hint: 'Ctrl+I', mark: 'italic', run: () => editor.chain().focus().toggleItalic().run() },
  { id: 'strike', icon: 'strike', label: 'Strikethrough', mark: 'strike', run: () => editor.chain().focus().toggleStrike().run() },
  { id: 'link', icon: 'link', label: 'Link', hint: 'Ctrl+K', mark: 'link', run: () => openLink() },
  { sep: true },
  { id: 'bullet', icon: 'list', label: 'Bulleted list', mark: 'bulletList', run: () => editor.chain().focus().toggleBulletList().run() },
  { id: 'ordered', icon: 'list-ordered', label: 'Numbered list', mark: 'orderedList', run: () => editor.chain().focus().toggleOrderedList().run() },
  { id: 'quote', icon: 'quote', label: 'Quote', mark: 'blockquote', run: () => editor.chain().focus().toggleBlockquote().run() },
  { sep: true },
  { id: 'code', icon: 'code', label: 'Code', mark: 'code', run: () => editor.chain().focus().toggleCode().run() },
  { id: 'codeblock', icon: 'code-block', label: 'Code block', mark: 'codeBlock', run: () => editor.chain().focus().toggleCodeBlock().run() },
];

const documentTools = [
  { id: 'h1', text: 'H1', label: 'Heading 1', mark: ['heading', { level: 1 }], run: () => editor.chain().focus().toggleHeading({ level: 1 }).run() },
  { id: 'h2', text: 'H2', label: 'Heading 2', mark: ['heading', { level: 2 }], run: () => editor.chain().focus().toggleHeading({ level: 2 }).run() },
  { id: 'h3', text: 'H3', label: 'Heading 3', mark: ['heading', { level: 3 }], run: () => editor.chain().focus().toggleHeading({ level: 3 }).run() },
  { sep: true },
  { id: 'bold', icon: 'bold', label: 'Bold', hint: 'Ctrl+B', mark: 'bold', run: () => editor.chain().focus().toggleBold().run() },
  { id: 'italic', icon: 'italic', label: 'Italic', hint: 'Ctrl+I', mark: 'italic', run: () => editor.chain().focus().toggleItalic().run() },
  { id: 'strike', icon: 'strike', label: 'Strikethrough', mark: 'strike', run: () => editor.chain().focus().toggleStrike().run() },
  { id: 'link', icon: 'link', label: 'Link', hint: 'Ctrl+K', mark: 'link', run: () => openLink() },
  { sep: true },
  { id: 'bullet', icon: 'list', label: 'Bulleted list', mark: 'bulletList', run: () => editor.chain().focus().toggleBulletList().run() },
  { id: 'ordered', icon: 'list-ordered', label: 'Numbered list', mark: 'orderedList', run: () => editor.chain().focus().toggleOrderedList().run() },
  { id: 'quote', icon: 'quote', label: 'Quote', mark: 'blockquote', run: () => editor.chain().focus().toggleBlockquote().run() },
  { id: 'rule', icon: 'rule', label: 'Divider', mark: null, run: () => editor.chain().focus().setHorizontalRule().run() },
];

const tools = computed(() => (isComposer.value ? composerTools : documentTools));

function isOn(tool) {
  if (!tool.mark) return false;
  return Array.isArray(tool.mark) ? editor.isActive(tool.mark[0], tool.mark[1]) : editor.isActive(tool.mark);
}

// ---------------------------------------------------------------------------
// Links
// ---------------------------------------------------------------------------

const link = reactive({ open: false, url: '', error: '' });
const linkInput = ref(null);

function openLink() {
  link.url = editor.getAttributes('link').href ?? '';
  link.error = '';
  link.open = true;
  nextTick(() => linkInput.value?.focus());
}

function closeLink() {
  link.open = false;
  editor.commands.focus();
}

function applyLink() {
  const href = normalizeLinkHref(link.url);
  if (!href) {
    link.error = 'Type a web address, such as example.com';
    return;
  }
  if (editor.state.selection.empty && !editor.isActive('link')) {
    // Nothing selected: the address becomes its own link text
    editor
      .chain()
      .focus()
      .insertContent({ type: 'text', text: href, marks: [{ type: 'link', attrs: { href } }] })
      .run();
  } else {
    editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
  }
  link.open = false;
}

function removeLink() {
  editor.chain().focus().extendMarkRange('link').unsetLink().run();
  link.open = false;
}

// ---------------------------------------------------------------------------
// Markdown source (document mode)
// ---------------------------------------------------------------------------

function toggleSource() {
  if (sourceMode.value) {
    editor.commands.setContent(loadHtml(props.modelValue), { emitUpdate: false });
    sourceMode.value = false;
    nextTick(() => editor.commands.focus());
  } else {
    link.open = false;
    sourceMode.value = true;
  }
}

function onSourceInput(ev) {
  lastEmitted = ev.target.value;
  emit('update:modelValue', ev.target.value);
}

// ---------------------------------------------------------------------------
// What a parent can ask of it
// ---------------------------------------------------------------------------

defineExpose({
  focus: (position = 'end') => editor.commands.focus(position),
  // The toolbar's @ button: put an "@" where the cursor is, and the menu opens by itself
  startMention() {
    if (!mentionsOn.value) return;
    const { from } = editor.state.selection;
    const before = from > 1 ? editor.state.doc.textBetween(from - 1, from) : '';
    editor
      .chain()
      .focus()
      .insertContent(before && !/\s/.test(before) ? ' @' : '@')
      .run();
  },
  isEmpty: () => editor.isEmpty,
  // Append a dropped .md/.txt file's words at the end of the current draft, as formatted Markdown.
  insertMarkdown(markdown) {
    if (!markdown || !String(markdown).trim()) return;
    const html = loadHtml(String(markdown));
    const needsBreak = !editor.isEmpty;
    editor
      .chain()
      .focus('end')
      .insertContent(needsBreak ? `<p></p>${html}` : html)
      .run();
  },
});
</script>

<template>
  <div class="rich-editor" :class="[`rich-editor--${mode}`, { 'is-disabled': disabled, 'is-source': sourceMode }]">
    <div v-if="formatting" class="rich-toolbar" role="toolbar" aria-label="Formatting">
      <template v-for="(t, i) in tools" :key="t.id || `sep-${i}`">
        <span v-if="t.sep" class="rich-sep" aria-hidden="true"></span>
        <button
          v-else
          type="button"
          class="icon-btn icon-btn--sm rich-tool"
          :class="{ 'is-active': !sourceMode && isOn(t) }"
          :aria-pressed="!sourceMode && isOn(t)"
          :aria-label="t.label"
          :title="t.hint ? `${t.label} (${t.hint})` : t.label"
          :disabled="disabled || sourceMode"
          @mousedown.prevent
          @click="t.run()"
        >
          <AppIcon v-if="t.icon" :name="t.icon" />
          <span v-else class="rich-tool-text" aria-hidden="true">{{ t.text }}</span>
        </button>
      </template>
      <button
        v-if="!isComposer"
        type="button"
        class="quiet-btn rich-source-toggle"
        :aria-pressed="sourceMode"
        @click="toggleSource"
      >
        <AppIcon name="source" /> {{ sourceMode ? 'Back to the page' : 'Markdown' }}
      </button>
    </div>

    <!-- Not a <form>: this editor often sits inside one (the constitution), and a nested submit would bubble out -->
    <div v-if="link.open" class="rich-link" role="group" aria-label="Link" @keydown.esc.stop.prevent="closeLink">
      <label class="visually-hidden" for="rich-link-url">Link address</label>
      <input
        id="rich-link-url"
        ref="linkInput"
        v-model="link.url"
        class="field-control field-control--sm"
        type="text"
        inputmode="url"
        autocomplete="off"
        placeholder="Paste or type a web address"
        @keydown.enter.prevent.stop="applyLink"
      />
      <button type="button" class="btn btn--sm btn--primary" @click="applyLink">Apply</button>
      <button v-if="editor.isActive('link')" type="button" class="btn btn--sm" @click="removeLink">Remove link</button>
      <button type="button" class="quiet-btn" @click="closeLink">Cancel</button>
      <p v-if="link.error" class="field-hint form-error" role="alert">{{ link.error }}</p>
    </div>

    <textarea
      v-if="sourceMode"
      class="field-control field-control--serif rich-source"
      :rows="rows"
      :value="modelValue"
      :aria-label="`${ariaLabel} (Markdown)`"
      :disabled="disabled"
      spellcheck="true"
      @input="onSourceInput"
    ></textarea>
    <EditorContent
      v-else
      :editor="editor"
      class="rich-content"
      :class="{ prose: !isComposer }"
      :style="!isComposer ? { '--rich-rows': rows } : undefined"
    />

    <Teleport to="body">
      <ul
        v-if="menu.open"
        class="mention-flyout"
        :class="{ 'is-below': menu.below }"
        :style="{ left: `${menu.x}px`, [menu.below ? 'top' : 'bottom']: `${menu.y}px` }"
        role="listbox"
        aria-label="Mention someone"
      >
        <li
          v-for="(item, i) in menu.items"
          :key="item.id"
          role="option"
          class="mention-option"
          :class="{ 'is-active': i === menu.index }"
          :aria-selected="i === menu.index"
          @mousedown.prevent="chooseMention(item)"
          @mousemove="menu.index = i"
        >
          <span v-if="item.kind === 'group'" class="mention-glyph" aria-hidden="true">@</span>
          <InhabitantMark v-else small :inhabitant="inhabitantFor(item)" />
          <span class="mention-text">
            <strong>@{{ item.label }}</strong>
            <small>{{ item.hint }}</small>
          </span>
        </li>
      </ul>
    </Teleport>
  </div>
</template>
