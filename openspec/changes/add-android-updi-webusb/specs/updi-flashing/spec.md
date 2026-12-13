# Spec Delta

## MODIFIED Requirements

### Requirement: Serial UPDI connection in the browser
The system SHALL connect to the light through a serial UPDI adapter selected by the
user in the browser, without any locally installed software. Support SHALL be
determined by detecting the Web Serial API, not by browser name, except on Android
(see "UPDI adapter on Android"). A serial port the user
granted on an earlier visit and that is plugged in SHALL be reused without the port chooser,
as defined in `isp-flashing` ("The chosen adapter decides the protocol").

#### Scenario: Supported browser
- **WHEN** the page is opened in a browser that supports Web Serial
- **THEN** the user can choose "UPDI adapter (serial)", pick a serial port and connect

#### Scenario: Unsupported browser
- **WHEN** the page is opened in a browser without Web Serial support
- **THEN** the page states that in-browser flashing needs a browser with Web Serial (for example Chrome, Edge or a recent Firefox), and the catalog and downloads stay usable

#### Scenario: Android browser without WebUSB
- **WHEN** the page is opened on Android in a browser without WebUSB, whether or not it has Web Serial
- **THEN** the page states that flashing on Android needs a browser with WebUSB (for example Chrome), and the catalog and downloads stay usable

#### Scenario: Granted port plugged in
- **WHEN** the only previously granted adapter that is plugged in is a serial port and the user starts connecting
- **THEN** the page connects to it over UPDI without opening the port chooser

## ADDED Requirements

### Requirement: UPDI adapter on Android
On Android, the system SHALL reach a CH340 UPDI adapter (USB 1A86:7523) through WebUSB, because Android's Web Serial chooser does not list USB-serial adapters. Choosing "UPDI adapter (serial)" SHALL open a USB device chooser limited to the CH340. The adapter SHALL then work for every UPDI step as it does on desktop. Support on Android SHALL be determined by detecting WebUSB. Other USB-serial chips are not supported on Android.

#### Scenario: Choosing the adapter on Android
- **WHEN** on Android the user chooses "UPDI adapter (serial)"
- **THEN** a USB device chooser opens that lists only CH340 adapters, and no Bluetooth devices

#### Scenario: Flashing from Android
- **WHEN** on Android the user picks the CH340 pogo adapter and a supported UPDI light is attached
- **THEN** connect, backup, identify, flash, verify and settings writes work as on desktop

#### Scenario: Granted CH340 plugged in on Android
- **WHEN** on Android the only previously granted adapter that is plugged in is a CH340 that has stayed plugged in since it was granted, for example after a page reload, and the user starts connecting
- **THEN** the page connects to it over UPDI without opening a chooser

#### Scenario: CH340 replugged on Android
- **WHEN** on Android the CH340 was unplugged and plugged in again since it was granted, and the user starts connecting
- **THEN** the page does not reuse it without asking, and choosing "UPDI adapter (serial)" opens the USB device chooser again

#### Scenario: Adapter cannot be opened on Android
- **WHEN** on Android the CH340 cannot be opened, for example because another app or tab is using it
- **THEN** the page says that the UPDI adapter could not be opened and why, and the workflow returns to the connect step

#### Scenario: Desktop unchanged
- **WHEN** the page is opened in a desktop browser with Web Serial
- **THEN** "UPDI adapter (serial)" opens the Web Serial port chooser as before
