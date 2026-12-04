'use strict';

/* Include the Security module, we will use this later to escape a HTML attribute*/
const Security = require('ep_etherpad-lite/static/js/security');
const underscore = require('ep_etherpad-lite/static/js/underscore');
// Sub-path import keeps the client bundle clean. Importing the top-level
// `ep_plugin_helpers` index pulls in every helper's getters; `settings` and
// `toggle` reach server-only modules (eejs, Settings) which esbuild can't
// resolve for the browser.
const {padToggle} = require('ep_plugin_helpers/pad-toggle');
let originalRight = 0;

// Same config as the server-side instance — must agree on pluginName,
// settingId, and l10nId for the checkbox ids and clientVars lookup to line up.
const referenceToggle = padToggle({
  pluginName: 'ep_reference',
  settingId: 'reference',
  l10nId: 'ep_reference.title',
  defaultLabel: 'Show Reference / Quote creator',
  defaultEnabled: false,
});

// Re-export so the helper sees pad-wide broadcasts and refreshes our state
// when another user toggles the pad-wide checkbox.
exports.handleClientMessage_CLIENT_MESSAGE = referenceToggle.handleClientMessage_CLIENT_MESSAGE;

exports.aceEditorCSS = () => ['ep_reference/static/css/editor.css'];

exports.aceRegisterBlockElements = () => ['reference', 'quotation'];
exports.aceRegisterLineAttributes = () => ['reference', 'quotation'];

exports.handleClientMessage_CUSTOM = (hook, context, cb) => {
  if (context.payload) {
    if (context.payload.action === 'recievereferenceMessage') {
      const message = context.payload.message;
      if (message) {
        $(message).each(function () {
          const title = this.meta.words[0].word;
          const text = this.glossary;
          $.gritter.add({title: `${title} - ${this.meta.synsetType}`, text});
          return false; // end the each
        });
      }
    }
  }
};

exports.aceInitialized = (hook, context) => {
  const editorInfo = context.editorInfo;
  editorInfo.ace_applyQuotation = exports.applyQuotation.bind(context);
};

exports.postAceInit = (name, context) => {
  context.ace.callWithAce((ace) => {
    const doc = ace.ace_getDocument();
    // Hide the controls by default -- I'm nto sure why I don't do this with CSS

    $(doc).find('head').append("<style type='text/css'>.control{display:none;}</style>");
    const $inner = $(doc).find('#innerdocbody');

    // On click ensure all image controls are hidden
    $inner.on('click', '.url > a', (e) => {
      console.log(e);
      loadPad(e.currentTarget.text);
      return false;
    });
  });

  referenceToggle.init({
    onChange: (enabled) => { enabled ? referenceShow() : referenceHide(); },
  });

  $('#referenceForm').submit((e) => {
    loadPad($('#referenceInput').val());
    e.preventDefault();
  });

  $('#quotationCreate').click((e) => {
    quotationCreate(e, context);
  });
  $('#referenceCreate').click((e) => {
    referenceCreate(e, context);
  });

  const padOuter = $('iframe[name="ace_outer"]').contents();
  const padInner = padOuter.find('iframe[name="ace_inner"]');

  padInner.contents().on('mousedown', 'reference', (e) => {
    loadReference(e);
  });
};

// Creates a quotation event when a user clicks on the button
// Gets the text string to quote and the padId
const quotationCreate = (e, context) => {
  let text = '';
  if (window.getSelection) {
    text = window.getSelection().toString();
  } else if (document.selection && document.selection.type !== 'Control') {
    text = document.selection.createRange().text;
  }

  const padId = $('#referenceInput').val();
  insertQuotation(padId, text, context);
};

// Creates a reference event when a user clicks on the button
// Gets the text string to reference and the padId
const referenceCreate = (e, context) => {
  const padId = $('#referenceInput').val();
  insertReference(padId, context);
};

// Inserts the quotation into the pad
const insertQuotation = (padId, text, context) => {
  const padeditor = require('ep_etherpad-lite/static/js/pad_editor').padeditor;

  // Clean the text - remove any trailing line breaks.
  text = text.replace(/\n$/, '');
  text = text.replace(/\r$/, '');

  // Put the clipboard into the pad
  padeditor.ace.replaceRange(undefined, undefined, text);

  // insert a line break
  // padeditor.ace.replaceRange(undefined, undefined, "\n");

  // Put the caret back into the pad
  padeditor.ace.focus();
  // How many line breaks are in the pasted text?
  const numberOfLines = text.split(/\r\n|\r|\n/).length;
  context.ace.callWithAce((ace) => { // call the function to apply the attribute inside ACE
    ace.ace_applyQuotation(padId, numberOfLines);
  }, 'reference', true); // TODO what's the second attribute do here?
};

// Inserts the reference into the pad
const insertReference = (padId, context) => {
  const padeditor = require('ep_etherpad-lite/static/js/pad_editor').padeditor;

  // Puts the completed form data in the pad.
  // padeditor.ace.replaceRange(undefined, undefined, "\n");
  padeditor.ace.replaceRange(undefined, undefined, `[[${padId}]]`);

  // Put the caret back into the pad
  padeditor.ace.focus();
};

// The referenced pad's exported HTML is untrusted (plugins add markup to it
// from pad attributes), so it is parsed inertly and only an allow-list of
// formatting tags and attributes is kept. Never pass it to .html().
const ALLOWED_TAGS = new Set((
  'a b blockquote br code del div em h1 h2 h3 h4 h5 h6 i img ins li ol p ' +
  'pre s span strike strong sub sup table tbody td th thead tr u ul').split(' '));
// Removed together with their content; any other unknown tag is unwrapped.
const DROPPED_TAGS = new Set((
  'applet base button embed form frame frameset iframe input link math ' +
  'meta noscript object script select style svg template textarea title').split(' '));
// Fragment-only links are not kept: ids are stripped and every kept link
// opens in a new tab, so a #fragment could never resolve in the preview.
const SAFE_HREF = /^(?:https?:|mailto:|\/)/i;
const SAFE_SRC = /^(?:https?:|\/|data:image\/(?:png|gif|jpe?g|webp);)/i;
const SAFE_STYLE = /^\s*text-align\s*:\s*(?:left|center|right|justify)\s*;?\s*$/i;

const sanitizeNode = (node) => {
  for (const child of [...node.childNodes]) {
    if (child.nodeType === Node.TEXT_NODE) continue;
    if (child.nodeType !== Node.ELEMENT_NODE) { child.remove(); continue; }
    const tag = child.tagName.toLowerCase();
    if (DROPPED_TAGS.has(tag)) { child.remove(); continue; }
    sanitizeNode(child);
    if (!ALLOWED_TAGS.has(tag)) { child.replaceWith(...child.childNodes); continue; }
    for (const {name, value} of [...child.attributes]) {
      const v = value.trim();
      const keep =
          (name === 'href' && tag === 'a' && SAFE_HREF.test(v)) ||
          (name === 'src' && tag === 'img' && SAFE_SRC.test(v)) ||
          (name === 'style' && SAFE_STYLE.test(v)) ||
          (name === 'start' && tag === 'ol' && /^\d+$/.test(v));
      if (!keep) child.removeAttribute(name);
    }
    if (tag === 'a') {
      child.setAttribute('target', '_blank');
      child.setAttribute('rel', 'noopener noreferrer');
    }
  }
};

exports.sanitizeExportHTML = (html) => {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const fragment = document.createDocumentFragment();
  // Keep the export's own stylesheet (generated server-side by core and
  // plugins, not from pad content) as plain text.
  for (const el of doc.querySelectorAll('head style')) {
    const style = document.createElement('style');
    style.textContent = el.textContent;
    fragment.appendChild(style);
  }
  sanitizeNode(doc.body);
  fragment.append(...doc.body.childNodes);
  return fragment;
};

// Loads a Pads HTML from the export endpoint
const loadPad = (padId) => {
  $.ajax({
    url: `./${encodeURIComponent(padId)}/export/html`,
    // Never let jQuery pick a dataType (e.g. script) from the response.
    dataType: 'text',
    success: (html) => {
      $('#reference').empty().append(exports.sanitizeExportHTML(html));
      $('#referenceCreate').attr('disabled', false);
      $('#quotationCreate').attr('disabled', false);
    },
  });
};

// Performed when a reference is clicked in the Pad, needs to know padId
const loadReference = (e) => {
  const padId = e.currentTarget.dataset.padid;
  loadPad(padId);
};

// Applies the line attribute to the previous line
exports.applyQuotation = function (padId, numberOfLines) {
  const rep = this.rep;
  const documentAttributeManager = this.documentAttributeManager;
  const lastLine = rep.selStart[0];
  const firstLine = lastLine - (numberOfLines - 1);

  // Line number is wrong if line breaks are copied...
  underscore(underscore.range(firstLine, lastLine + 1)).each((i) => {
    documentAttributeManager.setAttributeOnLine(i, 'quotation', padId); // make the line a task list
  });
};


exports.aceAttribsToClasses = (hook_name, args, cb) => {
  if (args.key === 'reference' && args.value !== '') {
    return cb([`reference:${args.value}`]);
  }
  if (args.key === 'quotation' && args.value !== '') {
    return cb([`quotation:${args.value}`]);
  }
};

// Here we convert the class reference into a tag
exports.aceDomLineProcessLineAttributes = (name, context) => {
  const cls = context.cls;
  let padId = /(?:^| )reference:([A-Za-z0-9]*)/.exec(cls);
  if (padId) {
    padId = padId[1];
    const modifier = {
      preHtml: `<reference data-padid="${padId}">`,
      postHtml: '</reference>',
      processedMarker: true,
    };
    return [modifier];
  }
  let qpadId = /(?:^| )quotation:([A-Za-z0-9]*)/.exec(cls);
  if (qpadId) {
    qpadId = qpadId[1];
    const modifier = {
      preHtml: `<quotation data-padid="${qpadId}">`,
      postHtml: '</quotation>',
      processedMarker: true,
    };
    return [modifier];
  }
};

// The below code is borrowed from ep_linkify and modified to open
// internally on click while maintaing the ability to open in a new window

exports.aceCreateDomLine = (name, context) => {
  let internalHref;
  let cls = context.cls;

  // TODO find a more elegant way.
  const inTimeslider = (timesliderRegexp.exec(document.location.href) != null);

  // if it already has the class of internalHref
  if (cls.indexOf('internalHref') >= 0) {
    cls = cls.replace(/(^| )internalHref:(\S+)/g, (x0, space, url) => {
      internalHref = url;
      return `${space}url`;
    });
  }

  if (internalHref) {
    const url = (inTimeslider ? '../' : './') + internalHref;
    const modifier = {
      extraOpenTags: `<a onClick="openInternally()" href="${Security.escapeHTMLAttribute(url)}">`,
      extraCloseTags: '</a>',
      cls,
    };
    return [modifier];
  }
  return;
};


/* Define the regular expressions we will use to detect if a
string looks like a reference to a pad IE [[foo]] */
const internalHrefRegexp = new RegExp(/\[\[([^\]]+)\]\]/g);

// Define a regexp to detect if we are in timeslider
const timesliderRegexp = new RegExp(/p\/[^/]*\/timeslider/g);

/* Take the string and remove the first and last 2 characters IE [[foo]] returns foo */
const linkSanitizingFn = (result) => {
  if (!result) return result;
  result.index += 2;
  const s = result[0];
  result[0] = s
      .substr(2, s.length - 4) // Skip the first two chars ([[) and omit the last ones (]])
      .replace(/\s+/g, '_'); // Every space will be replaced by an underscore
  return result;
};


/* CustomRegexp provides a wrapper around a RegExp Object which
  applies a given function to the result of the Regexp
  @param regexp the regexp to be wrapped
  @param sanitizeResultFn the function to be applied to the result.
*/
const CustomRegexp = function (regexp, sanitizeResultFn) {
  this.regexp = regexp;
  this.sanitizeResultFn = sanitizeResultFn;
};

CustomRegexp.prototype.exec = function (text) {
  const result = this.regexp.exec(text);
  return this.sanitizeResultFn(result);
};

/* getCustomRegexpFilter returns a linestylefilter compatible filter for a CustomRegexp
  @param customRegexp the CustomRegexp Object
  @param tag the tag to be filtered
  @param linestylefilter reference to linestylefilter module
*/
const getCustomRegexpFilter = (customRegexp, tag, linestylefilter) => {
  const filter = linestylefilter.getRegexpFilter(customRegexp, tag);
  return filter;
};

exports.aceGetFilterStack = (name, context) => {
  const linestylefilter = context.linestylefilter;
  const filter = getCustomRegexpFilter(
      new CustomRegexp(internalHrefRegexp, linkSanitizingFn),
      'internalHref',
      linestylefilter
  );
  return [filter];
};

const referenceShow = () => {
  $('#referenceContainer').show();

  // Commented out to leave to the user to decide
  /*
  // Hide chat and users
  if($('#options-chatandusers').is(":checked")){
    $('#options-chatandusers').click();
  }
  chat.stickToScreen(false);
  chat.hide();
  $('#chatbox').hide();
*/

  originalRight = $('#editorcontainer').css('right');
  $('#editorcontainer').css('right', '400px');
};

const referenceHide = () => {
  $('#referenceContainer').hide();
  $('#editorcontainer').css('right', originalRight);
};
