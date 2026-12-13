# Spec Delta

## MODIFIED Requirements

### Requirement: The chosen adapter decides the protocol
The system SHALL speak UPDI to a device picked as a serial port and ISP to a device picked as a
USBasp, and SHALL NOT probe or open a device the user has not picked or granted before.

#### Scenario: Two adapter choices
- **WHEN** no previously granted adapter is plugged in and the user starts connecting
- **THEN** the page offers "UPDI adapter (serial)" and "USBasp (ISP)", each opening its own device chooser

#### Scenario: Previously granted adapter plugged in
- **WHEN** exactly one adapter that the user granted on an earlier visit is plugged in and the user starts connecting
- **THEN** the page connects to it without a device chooser, using the protocol of that adapter

#### Scenario: Several granted adapters plugged in
- **WHEN** more than one previously granted adapter is plugged in and none of them is the adapter this page last opened
- **THEN** the page offers both adapter choices instead of picking one

#### Scenario: Several granted adapters, one of them used before
- **WHEN** more than one previously granted adapter is plugged in and one of them is the adapter this page last opened
- **THEN** the page offers that adapter as the first key, connecting without a device chooser, and still offers both adapter choices for another adapter

## ADDED Requirements

### Requirement: A reconnect reopens the adapter of the session
Within one visit, "reconnect" and "try again" SHALL reopen the adapter the page last opened, without a
device chooser, while that adapter is still granted and plugged in. This SHALL hold no matter which key
opened it, and also after the adapter was unplugged and plugged in again. When the page cannot tell which
granted, plugged-in adapter it used, it SHALL offer the adapter choices and SHALL NOT open a chooser by itself.

#### Scenario: Reconnect after the first pick
- **WHEN** the user connected by picking a serial port in the chooser, the connection is lost, and the user presses "reconnect"
- **THEN** the page connects to the same port without opening the chooser

#### Scenario: Try again after no light was found
- **WHEN** no light was found on the adapter the user picked and the user presses "try again"
- **THEN** the page connects to the same adapter again without opening a chooser

#### Scenario: Adapter plugged in again
- **WHEN** the adapter was unplugged and plugged in again after the connection was lost, and the user presses "reconnect"
- **THEN** the page connects to it without a chooser, as long as exactly one granted, plugged-in adapter of that kind has the same USB vendor and product id

#### Scenario: Adapter cannot be told apart
- **WHEN** the adapter was unplugged and two granted adapters of the same kind with the same USB vendor and product id are plugged in when the user presses "reconnect"
- **THEN** the page does not pick one and offers the adapter choices; a chooser opens only when the user presses one of them

#### Scenario: Adapter gone
- **WHEN** the adapter the page last opened is no longer plugged in and no adapter of its kind matches, and the user presses "reconnect"
- **THEN** the page connects to the one granted, plugged-in adapter if there is exactly one, else it offers the adapter choices
