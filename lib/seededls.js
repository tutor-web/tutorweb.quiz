/*jslint nomen: true, plusplus: true, browser:true, todo:true, regexp: true */
/*global require, module, Promise */

// What the dump writes, so what local storage needn't keep for a bundled
// lecture. 'uri' included, being the key it is stored under
var bundledFields = [
    'uri',
    'questions',
    'question_uri',
    'title',
    'next_uri',
    'slide_uri',
    'review_uri',
];

/**
  * Local storage for a build with content bundled into it.
  *
  * Wraps a JSONLocalStorage and keeps the app's own content out of it: a
  * lecture is stored as the student's state alone, and read back with the
  * bundle's content on top, so nothing the dump writes can go stale here.
  * With no bundle it all passes through, local storage being the only copy
  * of the content there is.
  *
  * Lectures go in and out through getLecture()/setLecture(), so nothing has
  * to guess what a lecture is from the value.
  *
  * NB: getLecture() is asynchronous because a bundled lecture is a file.
  * Preloading them all to keep a getItem() synchronous would be megabytes on
  * a phone, and empty lectures until it finished.
  *
  * backing: a JSONLocalStorage, i.e. objects in and out rather than strings
  * ajaxApi: where bundled content is read from, via contentUrl()
  */
module.exports = function SeededLocalStorage(backing, ajaxApi) {
    "use strict";
    // The content of the lecture last asked for. Only one: it can't change
    // without a new build, but a tutorial's worth of question listings is a
    // lot to hold on a phone, and a re-read is a local file and a parse
    var bundled = { uri: null, content: null };

    this.backing = backing;

    /** Promise of (lecUri)'s content, as the app bundled it */
    function bundledContent(lecUri) {
        if (bundled.uri !== lecUri) {
            bundled = {
                uri: lecUri,
                content: ajaxApi.getJson(ajaxApi.contentUrl(lecUri))['catch'](function (err) {
                    // Nothing worth keeping, so the next read tries again
                    if (bundled.uri === lecUri) {
                        bundled = { uri: null, content: null };
                    }
                    throw err;
                }),
            };
        }
        return bundled.content;
    }

    /**
      * (stored) with (content) on top, so a lecture drilled before an app
      * update takes the new build's questions, title and hist_sel.
      *
      * Settings are the field everyone has a say in: the student's, then
      * what a sync confirmed, then the lecture's own - 'hist_sel' alone,
      * which the dump states only where the lecture does.
      */
    function merged(stored, content, studentSettings) {
        var lec = Object.assign({}, stored, content);

        lec.settings = Object.assign(
            {},
            studentSettings || {},
            stored.settings || {},
            content.settings || {}
        );
        return lec;
    }

    /**
      * The fields a lecture has however little was stored for it, so a
      * reader can count its questions without first checking it has any
      */
    function withDefaults(lec, lecUri) {
        if (!lec.answerQueue) {
            lec.answerQueue = [];
        }
        if (!lec.questions) {
            lec.questions = [];
        }
        if (!lec.uri) {
            lec.uri = lecUri;
        }
        return lec;
    }

    /** (lecture) with the content the app already has taken back out */
    function withoutContent(lecture) {
        var out = Object.assign({}, lecture);

        bundledFields.forEach(function (k) {
            delete out[k];
        });
        return out;
    }

    this.removeItem = function (key) {
        return backing.removeItem(key);
    };

    this.getItem = function (key) {
        return backing.getItem(key);
    };

    this.setItem = function (key, value) {
        return backing.setItem(key, value);
    };

    this.listItems = function () {
        return backing.listItems();
    };

    /**
      * What registration drew for this student, which a lecture's own
      * settings sit on top of - the same key quizlib's
      * _studentRegistration() reads
      */
    function studentSettings() {
        return (backing.getItem('_student_registration') || {}).settings || {};
    }

    /** A lecture nothing is stored for: an error, or an empty one */
    function ifMissing(lecUri, missingOkay) {
        if (!missingOkay) {
            if (!backing.getItem('_subscriptions')) {
                throw new Error("Subscriptions not yet downloaded");
            }
            throw new Error("Unknown lecture: " + lecUri);
        }

        // NB: quizlib's syncLecture() fetching one we don't hold yet; the
        // empty structure is what tells it so
        return withDefaults({}, lecUri);
    }

    /**
      * Promise of the lecture at (lecUri): the student's state with the
      * bundle's content on top. Rejects rather than throwing, whatever the
      * complaint.
      *
      * lecUri: Which lecture. Required - there is no current one here
      * opts: Object containing:-
      *   * missingOkay: Resolve an empty lecture rather than rejecting
      *   * skipQuestions: The student's state alone, for summarising or
      *     counting a lecture rather than drilling it. Nothing to skip
      *     without a bundle, the content having been stored with it
      */
    this.getLecture = function (lecUri, opts) {
        var options = opts || {};

        return Promise.resolve().then(function () {
            var stored;

            if (!lecUri) {
                throw new Error("No lecture selected");
            }

            stored = backing.getItem(lecUri);
            if (!stored) {
                return ifMissing(lecUri, options.missingOkay);
            }
            stored = withDefaults(stored, lecUri);

            if (options.skipQuestions || !ajaxApi.isSeeded()) {
                return stored;
            }

            return bundledContent(lecUri).then(function (content) {
                return withDefaults(merged(stored, content, studentSettings()), lecUri);
            });
        });
    };

    /** Store (lecture) at (lecUri): for a bundled one, the student's state */
    this.setLecture = function (lecUri, lecture) {
        return backing.setItem(
            lecUri,
            ajaxApi.isSeeded() ? withoutContent(lecture) : lecture
        );
    };
};
