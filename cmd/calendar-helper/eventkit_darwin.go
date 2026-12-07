//go:build darwin && cgo

package main

/*
#cgo CFLAGS: -x objective-c -fobjc-arc
#cgo LDFLAGS: -framework Foundation -framework EventKit -framework CoreGraphics
#import <Foundation/Foundation.h>
#import <EventKit/EventKit.h>
#import <CoreGraphics/CoreGraphics.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>

// EKAuthorizationStatus values. Compared as numbers so the deprecated
// "authorized" name, which equals full access, is never spelled out.
enum { oriNotDetermined = 0, oriRestricted = 1, oriDenied = 2, oriFullAccess = 3, oriWriteOnly = 4 };

static int oriSupported(void) {
	if (@available(macOS 14.0, *)) {
		return 1;
	}
	return 0;
}

// oriStatus reads the permission state. A class method: it never asks.
static int oriStatus(void) {
	return (int)[EKEventStore authorizationStatusForEntityType:EKEntityTypeEvent];
}

static atomic_int oriRequestDone;

// oriRequestFullAccess asks for full access to events, which shows macOS's
// dialog when the state is "not determined", and pumps the run loop until the
// answer arrives or timeoutSeconds pass. Returns 1 when answered.
static int oriRequestFullAccess(double timeoutSeconds) {
	if (@available(macOS 14.0, *)) {
		@autoreleasepool {
			EKEventStore *store = [[EKEventStore alloc] init];
			atomic_store(&oriRequestDone, 0);
			[store requestFullAccessToEventsWithCompletion:^(BOOL granted, NSError *error) {
				atomic_store(&oriRequestDone, 1);
			}];
			NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:timeoutSeconds];
			while (atomic_load(&oriRequestDone) == 0 && [deadline timeIntervalSinceNow] > 0) {
				CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.1, false);
			}
			return atomic_load(&oriRequestDone);
		}
	}
	return 0;
}

// oriBool boxes a truth value as a JSON true or false. A C comparison or
// logical operator has type int, so @(a == b) boxes a number and is written as
// 1 or 0, which Go will not decode into a bool: every flag goes through here.
static NSNumber *oriBool(BOOL value) {
	return value ? @YES : @NO;
}

static char *oriJSON(id object) {
	NSError *error = nil;
	NSData *data = [NSJSONSerialization dataWithJSONObject:object options:0 error:&error];
	if (data == nil) {
		return NULL;
	}
	char *out = malloc(data.length + 1);
	if (out == NULL) {
		return NULL;
	}
	memcpy(out, data.bytes, data.length);
	out[data.length] = 0;
	return out;
}

// oriBoolProbe writes oriBool's answers for the expression shapes the reads
// below use, so a test can pin them as JSON booleans without calendar access.
static char *oriBoolProbe(void) {
	int kind = 2;
	BOOL flag = NO;
	return oriJSON(@{
		@"comparison" : oriBool(kind == 2),
		@"logical_or" : oriBool(flag || kind == 3),
		@"property" : oriBool(flag),
	});
}

static NSString *oriHexColor(CGColorRef color) {
	if (color == NULL) {
		return @"";
	}
	CGColorSpaceRef srgb = CGColorSpaceCreateWithName(kCGColorSpaceSRGB);
	CGColorRef converted = CGColorCreateCopyByMatchingToColorSpace(srgb, kCGRenderingIntentDefault, color, NULL);
	CGColorSpaceRelease(srgb);
	if (converted == NULL) {
		return @"";
	}
	NSString *out = @"";
	if (CGColorGetNumberOfComponents(converted) >= 3) {
		const CGFloat *c = CGColorGetComponents(converted);
		int r = (int)lround(fmax(0, fmin(1, c[0])) * 255);
		int g = (int)lround(fmax(0, fmin(1, c[1])) * 255);
		int b = (int)lround(fmax(0, fmin(1, c[2])) * 255);
		out = [NSString stringWithFormat:@"#%02X%02X%02X", r, g, b];
	}
	CGColorRelease(converted);
	return out;
}

static NSString *oriParticipantStatus(EKParticipantStatus status) {
	switch (status) {
	case EKParticipantStatusAccepted:
		return @"accepted";
	case EKParticipantStatusDeclined:
		return @"declined";
	case EKParticipantStatusTentative:
		return @"tentative";
	case EKParticipantStatusPending:
		return @"pending";
	default:
		return @"";
	}
}

static NSDictionary *oriEvent(EKEvent *e) {
	NSMutableArray *attendees = [NSMutableArray array];
	for (EKParticipant *p in (e.attendees ?: @[])) {
		[attendees addObject:@{
			@"name" : p.name ?: @"",
			@"url" : p.URL.absoluteString ?: @"",
			@"status" : oriParticipantStatus(p.participantStatus),
			@"self" : oriBool(p.isCurrentUser),
		}];
	}
	return @{
		@"identifier" : e.eventIdentifier ?: @"",
		@"calendar_id" : e.calendar.calendarIdentifier ?: @"",
		@"title" : e.title ?: @"",
		@"notes" : e.notes ?: @"",
		@"location" : e.location ?: @"",
		@"url" : e.URL.absoluteString ?: @"",
		@"start" : @(e.startDate.timeIntervalSince1970),
		@"end" : @(e.endDate.timeIntervalSince1970),
		@"occurrence" : e.occurrenceDate ? @(e.occurrenceDate.timeIntervalSince1970) : @0,
		@"time_zone" : e.timeZone.name ?: @"",
		@"all_day" : oriBool(e.allDay),
		@"recurring" : oriBool(e.hasRecurrenceRules || e.isDetached),
		@"canceled" : oriBool(e.status == EKEventStatusCanceled),
		@"organizer" : e.organizer.URL.absoluteString ?: @"",
		@"attendees" : attendees,
	};
}

// Every read below makes a fresh store, so a change made in the Calendar app,
// or access granted after this process started, shows on the next read. And
// every read checks full access first: a store must never be touched without
// it, so no read can cause the dialog.

static char *oriCalendars(void) {
	if (oriStatus() != oriFullAccess) {
		return NULL;
	}
	@autoreleasepool {
		EKEventStore *store = [[EKEventStore alloc] init];
		NSMutableArray *out = [NSMutableArray array];
		for (EKCalendar *c in [store calendarsForEntityType:EKEntityTypeEvent]) {
			[out addObject:@{
				@"id" : c.calendarIdentifier ?: @"",
				@"title" : c.title ?: @"",
				@"account_name" : c.source.title ?: @"",
				@"color" : oriHexColor(c.CGColor),
				@"subscribed" : oriBool(c.type == EKCalendarTypeSubscription),
				@"birthdays" : oriBool(c.type == EKCalendarTypeBirthday),
			}];
		}
		return oriJSON(@{@"calendars" : out});
	}
}

// calendarIDs is a JSON array of calendar ids; NULL or empty reads every
// event calendar.
static char *oriEvents(double start, double end, const char *calendarIDs) {
	if (oriStatus() != oriFullAccess) {
		return NULL;
	}
	@autoreleasepool {
		EKEventStore *store = [[EKEventStore alloc] init];
		NSMutableArray *calendars = nil;
		if (calendarIDs != NULL) {
			NSData *raw = [NSData dataWithBytes:calendarIDs length:strlen(calendarIDs)];
			NSArray *ids = [NSJSONSerialization JSONObjectWithData:raw options:0 error:nil];
			if ([ids isKindOfClass:[NSArray class]] && ids.count > 0) {
				calendars = [NSMutableArray array];
				for (id ident in ids) {
					if (![ident isKindOfClass:[NSString class]]) {
						continue;
					}
					EKCalendar *c = [store calendarWithIdentifier:ident];
					if (c == nil || (c.allowedEntityTypes & EKEntityMaskEvent) == 0) {
						return oriJSON(@{@"unknown_calendar" : @YES});
					}
					[calendars addObject:c];
				}
			}
		}
		NSPredicate *predicate = [store predicateForEventsWithStartDate:[NSDate dateWithTimeIntervalSince1970:start]
		                                                        endDate:[NSDate dateWithTimeIntervalSince1970:end]
		                                                      calendars:calendars];
		NSMutableArray *out = [NSMutableArray array];
		for (EKEvent *e in [store eventsMatchingPredicate:predicate]) {
			if (e.startDate == nil) {
				continue;
			}
			[out addObject:oriEvent(e)];
		}
		return oriJSON(@{@"events" : out});
	}
}

static char *oriEventWithIdentifier(const char *identifier) {
	if (oriStatus() != oriFullAccess) {
		return NULL;
	}
	@autoreleasepool {
		EKEventStore *store = [[EKEventStore alloc] init];
		NSString *ident = [NSString stringWithUTF8String:identifier];
		EKEvent *e = ident ? [store eventWithIdentifier:ident] : nil;
		if (e == nil || e.startDate == nil) {
			return oriJSON(@{@"found" : @NO});
		}
		return oriJSON(@{@"found" : @YES, @"event" : oriEvent(e)});
	}
}
*/
import "C"

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"time"
	"unsafe"

	"github.com/johnjallday/ori-agent/internal/maccalendar"
)

// eventKitStore reads calendars through EventKit. It keeps no state: every
// call reads afresh.
type eventKitStore struct{}

func newStore() maccalendar.Store { return eventKitStore{} }

// errNoAccess is returned when a read ran without full access. The service
// checks access before every read, so reaching it means access was switched
// off between the two checks.
var errNoAccess = errors.New("calendar access is not allowed")

func (eventKitStore) Access() maccalendar.Status {
	if C.oriSupported() == 0 {
		return maccalendar.Status{Access: maccalendar.AccessUnsupported, Reason: maccalendar.ReasonMacOSVersion}
	}
	switch int(C.oriStatus()) {
	case 0:
		return maccalendar.Status{Access: maccalendar.AccessNotAsked}
	case 1:
		return maccalendar.Status{Access: maccalendar.AccessRestricted}
	case 2:
		return maccalendar.Status{Access: maccalendar.AccessDenied}
	case 3:
		return maccalendar.Status{Access: maccalendar.AccessAllowed}
	case 4:
		return maccalendar.Status{Access: maccalendar.AccessAddOnly}
	default:
		return maccalendar.Status{Access: maccalendar.AccessDenied}
	}
}

// RequestFullAccess must run on the main thread (see init in main.go): the
// request-access subcommand calls it from main.
func (eventKitStore) RequestFullAccess(ctx context.Context) error {
	timeout := maccalendar.DefaultRequestTimeout
	if deadline, ok := ctx.Deadline(); ok {
		timeout = time.Until(deadline)
	}
	if timeout <= 0 {
		return ctx.Err()
	}
	C.oriRequestFullAccess(C.double(timeout.Seconds()))
	return nil
}

func (eventKitStore) Calendars() ([]maccalendar.RawCalendar, error) {
	raw := takeCString(C.oriCalendars())
	if raw == nil {
		return nil, errNoAccess
	}
	var out struct {
		Calendars []maccalendar.RawCalendar `json:"calendars"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, errors.New("calendar list could not be read")
	}
	return out.Calendars, nil
}

func (eventKitStore) Events(start, end time.Time, calendarIDs []string) ([]maccalendar.RawEvent, error) {
	var ids *C.char
	if len(calendarIDs) > 0 {
		encoded, err := json.Marshal(calendarIDs)
		if err != nil {
			return nil, err
		}
		ids = C.CString(string(encoded))
		defer C.free(unsafe.Pointer(ids))
	}
	raw := takeCString(C.oriEvents(C.double(unixSeconds(start)), C.double(unixSeconds(end)), ids))
	if raw == nil {
		return nil, errNoAccess
	}
	var out struct {
		UnknownCalendar bool          `json:"unknown_calendar"`
		Events          []eventRecord `json:"events"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, errors.New("event list could not be read")
	}
	if out.UnknownCalendar {
		return nil, maccalendar.ErrUnknownCalendar
	}
	events := make([]maccalendar.RawEvent, 0, len(out.Events))
	for _, rec := range out.Events {
		events = append(events, rec.raw())
	}
	return events, nil
}

func (eventKitStore) Event(identifier string) (maccalendar.RawEvent, bool, error) {
	cIdent := C.CString(identifier)
	defer C.free(unsafe.Pointer(cIdent))
	raw := takeCString(C.oriEventWithIdentifier(cIdent))
	if raw == nil {
		return maccalendar.RawEvent{}, false, errNoAccess
	}
	var out struct {
		Found bool        `json:"found"`
		Event eventRecord `json:"event"`
	}
	if err := json.Unmarshal(raw, &out); err != nil {
		return maccalendar.RawEvent{}, false, errors.New("event could not be read")
	}
	if !out.Found {
		return maccalendar.RawEvent{}, false, nil
	}
	return out.Event.raw(), true, nil
}

// eventRecord is an event as the Objective-C side writes it: dates as seconds
// since 1970.
type eventRecord struct {
	Identifier string                    `json:"identifier"`
	CalendarID string                    `json:"calendar_id"`
	Title      string                    `json:"title"`
	Notes      string                    `json:"notes"`
	Location   string                    `json:"location"`
	URL        string                    `json:"url"`
	Start      float64                   `json:"start"`
	End        float64                   `json:"end"`
	Occurrence float64                   `json:"occurrence"`
	TimeZone   string                    `json:"time_zone"`
	AllDay     bool                      `json:"all_day"`
	Recurring  bool                      `json:"recurring"`
	Canceled   bool                      `json:"canceled"`
	Organizer  string                    `json:"organizer"`
	Attendees  []maccalendar.RawAttendee `json:"attendees"`
}

func (r eventRecord) raw() maccalendar.RawEvent {
	return maccalendar.RawEvent{
		Identifier:     r.Identifier,
		CalendarID:     r.CalendarID,
		Title:          r.Title,
		Notes:          r.Notes,
		Location:       r.Location,
		URL:            r.URL,
		Start:          fromUnixSeconds(r.Start),
		End:            fromUnixSeconds(r.End),
		OccurrenceDate: fromUnixSeconds(r.Occurrence),
		TimeZone:       r.TimeZone,
		AllDay:         r.AllDay,
		Recurring:      r.Recurring,
		Canceled:       r.Canceled,
		Organizer:      r.Organizer,
		Attendees:      r.Attendees,
	}
}

func unixSeconds(t time.Time) float64 {
	return float64(t.UnixNano()) / 1e9
}

func fromUnixSeconds(s float64) time.Time {
	if s == 0 || math.IsNaN(s) || math.IsInf(s, 0) {
		return time.Time{}
	}
	whole := math.Floor(s)
	return time.Unix(int64(whole), int64((s-whole)*1e9))
}

// boolProbe is oriBoolProbe's JSON: how the reads above write their flags.
func boolProbe() []byte { return takeCString(C.oriBoolProbe()) }

// takeCString copies and frees a malloc'd C string. Nil means the C side
// returned NULL.
func takeCString(p *C.char) []byte {
	if p == nil {
		return nil
	}
	defer C.free(unsafe.Pointer(p))
	return C.GoBytes(unsafe.Pointer(p), C.int(C.strlen(p)))
}
