//go:build darwin && cgo

package main

/*
#cgo CFLAGS: -x objective-c -fobjc-arc
#cgo LDFLAGS: -framework Foundation -framework Contacts
#import <Foundation/Foundation.h>
#import <Contacts/Contacts.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>

// oriStatus reads the permission. A class method: it never asks.
static int oriStatus(void) {
	return (int)[CNContactStore authorizationStatusForEntityType:CNEntityTypeContacts];
}

static int oriAllowed(void) { return oriStatus() == CNAuthorizationStatusAuthorized; }

static atomic_int oriRequestDone;

// oriRequestAccess asks, which shows macOS's dialog when the permission is "not
// determined", and pumps the run loop until the answer arrives or
// timeoutSeconds pass.
static void oriRequestAccess(double timeoutSeconds) {
	@autoreleasepool {
		CNContactStore *store = [[CNContactStore alloc] init];
		atomic_store(&oriRequestDone, 0);
		[store requestAccessForEntityType:CNEntityTypeContacts
		                completionHandler:^(BOOL granted, NSError *error) {
			atomic_store(&oriRequestDone, 1);
		}];
		NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:timeoutSeconds];
		while (atomic_load(&oriRequestDone) == 0 && [deadline timeIntervalSinceNow] > 0) {
			CFRunLoopRunInMode(kCFRunLoopDefaultMode, 0.1, false);
		}
	}
}

static char *oriJSON(id object) {
	NSData *data = [NSJSONSerialization dataWithJSONObject:object options:0 error:nil];
	char *out = data ? malloc(data.length + 1) : NULL;
	if (out == NULL) {
		return NULL;
	}
	memcpy(out, data.bytes, data.length);
	out[data.length] = 0;
	return out;
}

static NSString *oriText(const char *text) { return [NSString stringWithUTF8String:text] ?: @""; }

static char *oriMobileLabel(void) { return strdup(CNLabelPhoneNumberMobile.UTF8String); }

// Every function below checks the permission first: without it the framework
// would ask. Each makes a fresh store, so what changed meanwhile shows. NULL or
// 0 is a failure, an exception of the framework's among them: it throws when a
// field is read that was not asked for.

static char *oriRead(void) {
	if (!oriAllowed()) {
		return NULL;
	}
	@autoreleasepool {
		@try {
			CNContactStore *store = [[CNContactStore alloc] init];
			NSArray *keys = @[
				CNContactIdentifierKey, CNContactGivenNameKey, CNContactMiddleNameKey, CNContactFamilyNameKey, CNContactNicknameKey,
				CNContactOrganizationNameKey, CNContactPhoneNumbersKey, CNContactBirthdayKey
			];
			// The contacts as the Contacts app shows them, to tell which cards
			// belong to one person.
			NSMutableDictionary<NSString *, CNContact *> *shown = [NSMutableDictionary dictionary];
			CNContactFetchRequest *unified = [[CNContactFetchRequest alloc] initWithKeysToFetch:@[ CNContactIdentifierKey ]];
			if (![store enumerateContactsWithFetchRequest:unified error:nil usingBlock:^(CNContact *c, BOOL *stop) { shown[c.identifier] = c; }]) {
				return NULL;
			}
			NSArray<CNContainer *> *containers = [store containersMatchingPredicate:nil error:nil];
			if (containers == nil) {
				return NULL;
			}
			NSMutableArray *accounts = [NSMutableArray array];
			NSMutableArray *cards = [NSMutableArray array];
			for (CNContainer *container in containers) {
				[accounts addObject:@{@"id" : container.identifier, @"name" : container.name ?: @""}];
				CNContactFetchRequest *request = [[CNContactFetchRequest alloc] initWithKeysToFetch:keys];
				request.predicate = [CNContact predicateForContactsInContainerWithIdentifier:container.identifier];
				request.unifyResults = NO;
				BOOL read = [store enumerateContactsWithFetchRequest:request error:nil usingBlock:^(CNContact *c, BOOL *stop) {
					NSString *person = c.identifier;
					if (shown[person] == nil) {
						for (CNContact *one in shown.allValues) {
							if ([one isUnifiedWithContactWithIdentifier:c.identifier]) {
								person = one.identifier;
								break;
							}
						}
					}
					NSMutableArray *numbers = [NSMutableArray array];
					for (CNLabeledValue<CNPhoneNumber *> *number in c.phoneNumbers) {
						[numbers addObject:@{@"label" : number.label ?: @"", @"value" : number.value.stringValue ?: @""}];
					}
					NSMutableDictionary *card = [@{
						@"id" : c.identifier,
						@"person" : person,
						@"account" : container.identifier,
						@"given" : c.givenName ?: @"",
						@"middle" : c.middleName ?: @"",
						@"family" : c.familyName ?: @"",
						@"nickname" : c.nickname ?: @"",
						@"organization" : c.organizationName ?: @"",
						@"numbers" : numbers,
					} mutableCopy];
					NSDateComponents *born = c.birthday;
					if (born != nil) {
						card[@"birthday"] = @{
							@"month" : @(born.month == NSDateComponentUndefined ? 0 : born.month),
							@"day" : @(born.day == NSDateComponentUndefined ? 0 : born.day),
							@"year" : @(born.year == NSDateComponentUndefined ? 0 : born.year),
						};
					}
					[cards addObject:card];
				}];
				if (!read) {
					return NULL;
				}
			}
			return oriJSON(@{@"accounts" : accounts, @"default" : [store defaultContainerIdentifier] ?: @"", @"cards" : cards});
		} @catch (NSException *e) {
			return NULL;
		}
	}
}

// oriCard fetches one card of one account, and not the contact it is shown in.
static CNContact *oriCard(CNContactStore *store, NSString *identifier, NSArray *keys) {
	CNContactFetchRequest *request = [[CNContactFetchRequest alloc] initWithKeysToFetch:keys];
	request.predicate = [CNContact predicateForContactsWithIdentifiers:@[ identifier ]];
	request.unifyResults = NO;
	__block CNContact *found = nil;
	[store enumerateContactsWithFetchRequest:request error:nil usingBlock:^(CNContact *c, BOOL *stop) {
		if ([c.identifier isEqualToString:identifier]) {
			found = c;
			*stop = YES;
		}
	}];
	return found;
}

static CNLabeledValue *oriNumber(const char *label, const char *value) {
	return [CNLabeledValue labeledValueWithLabel:oriText(label) value:[CNPhoneNumber phoneNumberWithStringValue:oriText(value)]];
}

static int oriAddNumber(const char *card, const char *label, const char *value) {
	if (!oriAllowed()) {
		return 0;
	}
	@autoreleasepool {
		@try {
			CNContactStore *store = [[CNContactStore alloc] init];
			CNMutableContact *contact = [oriCard(store, oriText(card), @[ CNContactPhoneNumbersKey ]) mutableCopy];
			if (contact == nil) {
				return 0;
			}
			contact.phoneNumbers = [contact.phoneNumbers arrayByAddingObject:oriNumber(label, value)];
			CNSaveRequest *save = [[CNSaveRequest alloc] init];
			[save updateContact:contact];
			return [store executeSaveRequest:save error:nil] ? 1 : 0;
		} @catch (NSException *e) {
			return 0;
		}
	}
}

static int oriAddContact(const char *account, const char *given, const char *family, const char *label, const char *value) {
	if (!oriAllowed()) {
		return 0;
	}
	@autoreleasepool {
		@try {
			CNMutableContact *contact = [[CNMutableContact alloc] init];
			contact.givenName = oriText(given);
			contact.familyName = oriText(family);
			contact.phoneNumbers = @[ oriNumber(label, value) ];
			CNSaveRequest *save = [[CNSaveRequest alloc] init];
			[save addContact:contact toContainerWithIdentifier:oriText(account)];
			return [[[CNContactStore alloc] init] executeSaveRequest:save error:nil] ? 1 : 0;
		} @catch (NSException *e) {
			return 0;
		}
	}
}

static int oriRemoveNumber(const char *card, const char *label, const char *value) {
	if (!oriAllowed()) {
		return 0;
	}
	@autoreleasepool {
		@try {
			CNContactStore *store = [[CNContactStore alloc] init];
			CNMutableContact *contact = [oriCard(store, oriText(card), @[ CNContactPhoneNumbersKey ]) mutableCopy];
			if (contact == nil) {
				return 0;
			}
			NSMutableArray *kept = [NSMutableArray array];
			for (CNLabeledValue<CNPhoneNumber *> *number in contact.phoneNumbers) {
				if (![(number.label ?: @"") isEqualToString:oriText(label)] || ![number.value.stringValue isEqualToString:oriText(value)]) {
					[kept addObject:number];
				}
			}
			if (kept.count + 1 != contact.phoneNumbers.count) {
				return 0;
			}
			contact.phoneNumbers = kept;
			CNSaveRequest *save = [[CNSaveRequest alloc] init];
			[save updateContact:contact];
			return [store executeSaveRequest:save error:nil] ? 1 : 0;
		} @catch (NSException *e) {
			return 0;
		}
	}
}

static int oriRemoveContact(const char *card) {
	if (!oriAllowed()) {
		return 0;
	}
	@autoreleasepool {
		@try {
			CNContactStore *store = [[CNContactStore alloc] init];
			CNMutableContact *contact = [oriCard(store, oriText(card), @[ CNContactIdentifierKey ]) mutableCopy];
			if (contact == nil) {
				return 0;
			}
			CNSaveRequest *save = [[CNSaveRequest alloc] init];
			[save deleteContact:contact];
			return [store executeSaveRequest:save error:nil] ? 1 : 0;
		} @catch (NSException *e) {
			return 0;
		}
	}
}

// oriOtherFields names the fields of a card that hold anything and that oriRead
// does not return. The note is not among them: asking for it fails without a
// permission of its own.
static char *oriOtherFields(const char *card) {
	if (!oriAllowed()) {
		return NULL;
	}
	@autoreleasepool {
		@try {
			NSArray *keys = @[
				CNContactNamePrefixKey, CNContactNameSuffixKey, CNContactPreviousFamilyNameKey, CNContactDepartmentNameKey, CNContactJobTitleKey,
				CNContactPhoneticGivenNameKey, CNContactPhoneticMiddleNameKey, CNContactPhoneticFamilyNameKey, CNContactPhoneticOrganizationNameKey,
				CNContactNonGregorianBirthdayKey, CNContactImageDataAvailableKey, CNContactTypeKey, CNContactEmailAddressesKey,
				CNContactPostalAddressesKey, CNContactDatesKey, CNContactUrlAddressesKey, CNContactRelationsKey, CNContactSocialProfilesKey,
				CNContactInstantMessageAddressesKey
			];
			CNContact *contact = oriCard([[CNContactStore alloc] init], oriText(card), keys);
			if (contact == nil) {
				return NULL;
			}
			NSMutableArray *filled = [NSMutableArray array];
			for (NSString *key in keys) {
				id value = [contact valueForKey:key];
				BOOL empty = value == nil || ([value isKindOfClass:[NSString class]] && [value length] == 0) ||
				             ([value isKindOfClass:[NSArray class]] && [value count] == 0) ||
				             ([value isKindOfClass:[NSNumber class]] && [value integerValue] == 0);
				if (!empty) {
					[filled addObject:key];
				}
			}
			return oriJSON(filled);
		} @catch (NSException *e) {
			return NULL;
		}
	}
}

static char *oriHistory(void) {
	if (!oriAllowed()) {
		return NULL;
	}
	@autoreleasepool {
		@try {
			NSData *mark = [[CNContactStore alloc] init].currentHistoryToken;
			return mark ? oriJSON(@[ [mark base64EncodedStringWithOptions:0] ]) : NULL;
		} @catch (NSException *e) {
			return NULL;
		}
	}
}

// oriChangedSince lists the cards that the history names since mark, changes of
// a group they are in among them. "whole" is false when the history starts
// over, so that what came before is not in it.
static char *oriChangedSince(const char *mark) {
	if (!oriAllowed()) {
		return NULL;
	}
	@autoreleasepool {
		@try {
			CNChangeHistoryFetchRequest *request = [[CNChangeHistoryFetchRequest alloc] init];
			request.startingToken = [[NSData alloc] initWithBase64EncodedString:oriText(mark) options:0];
			request.shouldUnifyResults = NO;
			request.includeGroupChanges = YES;
			if (request.startingToken.length == 0) {
				return NULL;
			}
			CNFetchResult<NSEnumerator<CNChangeHistoryEvent *> *> *result =
				[[[CNContactStore alloc] init] enumeratorForChangeHistoryFetchRequest:request error:nil];
			if (result == nil) {
				return NULL;
			}
			NSMutableArray *cards = [NSMutableArray array];
			BOOL whole = YES;
			for (CNChangeHistoryEvent *event in result.value) {
				NSString *card = nil;
				if ([event isKindOfClass:[CNChangeHistoryDropEverythingEvent class]]) {
					whole = NO;
				} else if ([event isKindOfClass:[CNChangeHistoryAddContactEvent class]]) {
					card = ((CNChangeHistoryAddContactEvent *)event).contact.identifier;
				} else if ([event isKindOfClass:[CNChangeHistoryUpdateContactEvent class]]) {
					card = ((CNChangeHistoryUpdateContactEvent *)event).contact.identifier;
				} else if ([event isKindOfClass:[CNChangeHistoryDeleteContactEvent class]]) {
					card = ((CNChangeHistoryDeleteContactEvent *)event).contactIdentifier;
				} else if ([event isKindOfClass:[CNChangeHistoryAddMemberToGroupEvent class]]) {
					card = ((CNChangeHistoryAddMemberToGroupEvent *)event).member.identifier;
				} else if ([event isKindOfClass:[CNChangeHistoryRemoveMemberFromGroupEvent class]]) {
					card = ((CNChangeHistoryRemoveMemberFromGroupEvent *)event).member.identifier;
				}
				if (card != nil) {
					[cards addObject:card];
				}
			}
			return oriJSON(@{@"cards" : cards, @"whole" : whole ? @YES : @NO});
		} @catch (NSException *e) {
			return NULL;
		}
	}
}
*/
import "C"

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"time"
	"unsafe"

	"github.com/johnjallday/ori-agent/internal/maccontacts"
)

// contactsStore reaches the address book through the Contacts framework. It
// keeps no state and decides nothing.
type contactsStore struct{}

func newStore() maccontacts.Store { return contactsStore{} }

// errFramework is every failure of the framework's. Its own words can hold a
// name, so they go nowhere.
var errFramework = errors.New("the contacts framework did not do it")

func (contactsStore) Access() maccontacts.Status {
	switch int(C.oriStatus()) {
	case 0:
		return maccontacts.Status{Access: maccontacts.AccessNotAsked}
	case 1:
		return maccontacts.Status{Access: maccontacts.AccessRestricted}
	case 3:
		return maccontacts.Status{Access: maccontacts.AccessAllowed}
	default:
		return maccontacts.Status{Access: maccontacts.AccessDenied}
	}
}

// RequestAccess must run on the main thread (see init in main.go).
func (contactsStore) RequestAccess(ctx context.Context) error {
	timeout := maccontacts.DefaultRequestTimeout
	if deadline, ok := ctx.Deadline(); ok {
		timeout = time.Until(deadline)
	}
	if timeout > 0 {
		C.oriRequestAccess(C.double(timeout.Seconds()))
	}
	return nil
}

func (contactsStore) Read() (book maccontacts.Book, err error) {
	return book, decode(C.oriRead(), &book)
}

func (contactsStore) AddNumber(card string, number maccontacts.Number) error {
	return with(func(s []*C.char) C.int { return C.oriAddNumber(s[0], s[1], s[2]) }, card, number.Label, number.Value)
}

func (contactsStore) AddContact(account, given, family string, number maccontacts.Number) error {
	return with(func(s []*C.char) C.int { return C.oriAddContact(s[0], s[1], s[2], s[3], s[4]) }, account, given, family, number.Label, number.Value)
}

func (contactsStore) RemoveNumber(card string, number maccontacts.Number) error {
	return with(func(s []*C.char) C.int { return C.oriRemoveNumber(s[0], s[1], s[2]) }, card, number.Label, number.Value)
}

func (contactsStore) RemoveContact(card string) error {
	return with(func(s []*C.char) C.int { return C.oriRemoveContact(s[0]) }, card)
}

func (contactsStore) OtherFields(card string) (fields []string, err error) {
	asked := C.CString(card)
	defer C.free(unsafe.Pointer(asked))
	err = decode(C.oriOtherFields(asked), &fields)
	return fields, err
}

func (contactsStore) History() ([]byte, error) {
	var mark [][]byte
	if err := decode(C.oriHistory(), &mark); err != nil || len(mark) != 1 {
		return nil, errFramework
	}
	return mark[0], nil
}

func (contactsStore) ChangedSince(mark []byte) ([]string, bool, error) {
	asked := C.CString(base64.StdEncoding.EncodeToString(mark))
	defer C.free(unsafe.Pointer(asked))
	var since struct {
		Cards []string `json:"cards"`
		Whole bool     `json:"whole"`
	}
	err := decode(C.oriChangedSince(asked), &since)
	return since.Cards, since.Whole, err
}

// with hands texts to one write and frees them.
func with(write func([]*C.char) C.int, texts ...string) error {
	handed := make([]*C.char, len(texts))
	for i, text := range texts {
		handed[i] = C.CString(text)
		defer C.free(unsafe.Pointer(handed[i]))
	}
	if write(handed) == 0 {
		return errFramework
	}
	return nil
}

// decode reads and frees the JSON the framework side wrote. Nil is a failure.
func decode(raw *C.char, into any) error {
	if raw == nil {
		return errFramework
	}
	defer C.free(unsafe.Pointer(raw))
	if json.Unmarshal([]byte(C.GoString(raw)), into) != nil {
		return errFramework
	}
	return nil
}

// mobileLabel is the framework's own word for "mobile".
func mobileLabel() string {
	raw := C.oriMobileLabel()
	defer C.free(unsafe.Pointer(raw))
	return C.GoString(raw)
}
