-- ============================================================================
-- Fleet Pre-Trip Inspection System - Script for a NEW database
-- 只用于新的服务器：数据库已经存在时，脚本不会更改任何东西
-- Target Environment: SSMS / SQL Server 2016+
-- Server: 192.168.1.80 | User: sa
-- Database: FleetInspectionDB
-- ============================================================================

USE master;
GO

-- 1. 数据库已经存在：停止，不删除、不更改任何资料
IF EXISTS (SELECT name FROM sys.databases WHERE name = N'FleetInspectionDB')
BEGIN
    RAISERROR('FleetInspectionDB exists already. Nothing was changed: this script is only for a new server. To start again on purpose, make a backup, delete the database yourself and run the script once more.', 16, 1);
    SET NOEXEC ON; -- everything below is skipped
END
GO

-- 2. 重新创建全新的空白数据库
PRINT 'Creating fresh FleetInspectionDB...';
CREATE DATABASE FleetInspectionDB;
GO

USE FleetInspectionDB;
GO

-- ============================================================================
-- TABLE 1: Vehicles (车辆档案表)
-- Primary Key: VehicleNo (车牌号，唯一自然键)
-- ============================================================================
CREATE TABLE dbo.Vehicles (
    VehicleNo NVARCHAR(50) NOT NULL,
    [No] INT NULL,
    CardNo NVARCHAR(100) NULL,
    PinNo NVARCHAR(50) NULL,
    Litre DECIMAL(10, 2) NULL,
    LimitRm DECIMAL(10, 2) NULL,
    Area NVARCHAR(50) NULL,
    Branch NVARCHAR(50) NOT NULL, -- 车站代码 (e.g., BL, KL, KJ, etc.)
    CostCenter NVARCHAR(50) NULL,
    Brand NVARCHAR(100) NULL,
    LogoDate NVARCHAR(50) NULL,
    Advertisement NVARCHAR(255) NULL,
    YearOfMade INT NULL,
    Model NVARCHAR(100) NULL,
    EngineNo NVARCHAR(100) NULL,
    ChassisNo NVARCHAR(100) NULL,
    RegistrationDate NVARCHAR(50) NULL,
    TruckCategory NVARCHAR(50) NOT NULL DEFAULT 'Feeder', -- 'Feeder' 或 'Small Truck'
    Capacity DECIMAL(10, 2) NULL,
    Permit NVARCHAR(100) NULL DEFAULT 'JPJ',
    TyreSize NVARCHAR(50) NULL,
    BatteryType NVARCHAR(50) NULL,
    Ages INT NULL,
    CurrentStatus NVARCHAR(50) NOT NULL DEFAULT 'Pending Inspection', -- 'Ready' | 'Pending Inspection' | 'Grounded'
    CurrentOdometer INT NOT NULL DEFAULT 0,
    AssignedRoute NVARCHAR(150) NULL,
    LastInspectionDate DATETIME2 NULL,
    LastInspectionCode NVARCHAR(50) NULL,
    LastDriverName NVARCHAR(100) NULL,
    QrToken NVARCHAR(50) NULL, -- Static randomized secret token for anti-guessing/anti-spoofing QR validation
    CreatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    UpdatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_Vehicles PRIMARY KEY CLUSTERED (VehicleNo)
);
GO

CREATE NONCLUSTERED INDEX IX_Vehicles_Branch ON dbo.Vehicles(Branch);
CREATE NONCLUSTERED INDEX IX_Vehicles_Status ON dbo.Vehicles(CurrentStatus);
CREATE NONCLUSTERED INDEX IX_Vehicles_Category ON dbo.Vehicles(TruckCategory);
GO

-- ============================================================================
-- TABLE 2: Drivers (司机/业务员信息表)
-- Primary Key: EmployeeId (员工编号 e.g. 'SF9001')
-- Unique Key: LoginId (4位/工号登录标识)
-- ============================================================================
CREATE TABLE dbo.Drivers (
    EmployeeId NVARCHAR(50) NOT NULL,
    [No] INT NULL,
    LoginId NVARCHAR(50) NOT NULL,
    [Password] NVARCHAR(255) NOT NULL DEFAULT 'password',
    [Name] NVARCHAR(150) NOT NULL,
    Designation NVARCHAR(50) NOT NULL DEFAULT 'SALESMAN', -- SALESMAN, SPV, DRIVER
    Depot NVARCHAR(50) NOT NULL,                          -- BL, KL, KJ, etc.
    DepotName NVARCHAR(100) NULL,
    Depots NVARCHAR(500) NULL,                            -- Senior / Executive SPV: all depots, e.g. BL,KL
    LicenseType NVARCHAR(100) NULL,
    Phone NVARCHAR(50) NULL,
    DateCreated NVARCHAR(50) NULL,
    [Status] CHAR(1) NOT NULL DEFAULT 'A',                -- 'A' = Active, 'I' = Inactive
    AvatarUrl NVARCHAR(500) NULL,
    FailedAttempts INT NOT NULL DEFAULT 0,
    LockedUntil DATETIME2 NULL,
    CreatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    UpdatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_Drivers PRIMARY KEY CLUSTERED (EmployeeId),
    CONSTRAINT UQ_Drivers_LoginId UNIQUE (LoginId)
);
GO

CREATE NONCLUSTERED INDEX IX_Drivers_Depot ON dbo.Drivers(Depot);
CREATE NONCLUSTERED INDEX IX_Drivers_Status ON dbo.Drivers([Status]);
GO

-- ============================================================================
-- TABLE 3: Inspections (出车检查总单 / 放行证表)
-- Primary Key: InspectionId (e.g. 'INSP-20260930-001')
-- Foreign Keys: VehicleNo -> Vehicles, DriverId -> Drivers
-- ============================================================================
CREATE TABLE dbo.Inspections (
    InspectionId NVARCHAR(50) NOT NULL,
    [Timestamp] DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    FormattedDate NVARCHAR(50) NOT NULL,
    DriverId NVARCHAR(50) NULL,
    DriverName NVARCHAR(150) NOT NULL,
    DriverDesignation NVARCHAR(50) NULL,
    DriverDepot NVARCHAR(50) NULL,
    VehicleNo NVARCHAR(50) NOT NULL,
    VehicleBrand NVARCHAR(100) NULL,
    VehicleModel NVARCHAR(100) NULL,
    VehicleBranch NVARCHAR(50) NULL,
    TruckCategory NVARCHAR(50) NULL,
    [Route] NVARCHAR(150) NULL,
    Odometer INT NOT NULL DEFAULT 0,
    FuelLevel INT NOT NULL DEFAULT 100,            -- 0 ~ 100%
    HealthDeclaration BIT NOT NULL DEFAULT 1,      -- 司机健康申报 (1=合规)
    OverallResult NVARCHAR(20) NOT NULL,           -- 'Pass' | 'Fail'
    DefectCount INT NOT NULL DEFAULT 0,
    DefectSummary NVARCHAR(MAX) NULL,
    GpsLat DECIMAL(10, 7) NULL,
    GpsLng DECIMAL(10, 7) NULL,
    GpsAccuracy DECIMAL(10, 2) NULL,
    GpsAddress NVARCHAR(500) NULL,
    -- 司机出车 5 项自律申报 (Driver Declaration)
    DriverDeclUniform BIT NOT NULL DEFAULT 1,
    DriverDeclFit BIT NOT NULL DEFAULT 1,
    DriverDeclSubstanceFree BIT NOT NULL DEFAULT 1,
    DriverDeclScheduleRest BIT NOT NULL DEFAULT 1,
    DriverDeclCargoSafe BIT NOT NULL DEFAULT 1,
    SignatureData NVARCHAR(MAX) NULL,              -- Base64 手写数字签名
    RawDataJson NVARCHAR(MAX) NULL,                -- 完整原始检查结构快照 (JSON 存储保证审计不可篡改)
    CreatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_Inspections PRIMARY KEY CLUSTERED (InspectionId),
    CONSTRAINT FK_Inspections_Vehicles FOREIGN KEY (VehicleNo) 
        REFERENCES dbo.Vehicles (VehicleNo) ON UPDATE CASCADE,
    CONSTRAINT FK_Inspections_Drivers FOREIGN KEY (DriverId) 
        REFERENCES dbo.Drivers (EmployeeId) ON UPDATE CASCADE ON DELETE SET NULL
);
GO

CREATE NONCLUSTERED INDEX IX_Inspections_VehicleNo ON dbo.Inspections(VehicleNo);
CREATE NONCLUSTERED INDEX IX_Inspections_DriverId ON dbo.Inspections(DriverId);
CREATE NONCLUSTERED INDEX IX_Inspections_Timestamp ON dbo.Inspections([Timestamp] DESC);
CREATE NONCLUSTERED INDEX IX_Inspections_OverallResult ON dbo.Inspections(OverallResult);
GO

-- ============================================================================
-- TABLE 4: InspectionItems (10点检验明细子表)
-- Foreign Key: InspectionId -> Inspections (级联删除)
-- ============================================================================
CREATE TABLE dbo.InspectionItems (
    ItemId INT IDENTITY(1,1) NOT NULL,
    InspectionId NVARCHAR(50) NOT NULL,
    ItemKey NVARCHAR(100) NOT NULL,               -- e.g. 'lights_indicators', 'emergency_equipment'
    Code INT NOT NULL,                            -- 1 ~ 10
    Category NVARCHAR(100) NULL,
    Title NVARCHAR(200) NOT NULL,
    Subtext NVARCHAR(500) NULL,
    [Status] NVARCHAR(20) NOT NULL DEFAULT 'Pass',-- 'Pass' | 'Fail' | 'NA'
    DefectNote NVARCHAR(MAX) NULL,
    PhotoUrl NVARCHAR(MAX) NULL,
    SystemChecksJson NVARCHAR(MAX) NULL,          -- 子项详细勾选状态 (JSON 格式，如灯光5项、APAD应急设备各件)
    CreatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_InspectionItems PRIMARY KEY CLUSTERED (ItemId),
    CONSTRAINT FK_InspectionItems_Inspections FOREIGN KEY (InspectionId) 
        REFERENCES dbo.Inspections (InspectionId) ON DELETE CASCADE
);
GO

CREATE NONCLUSTERED INDEX IX_InspectionItems_InspectionId ON dbo.InspectionItems(InspectionId);
CREATE NONCLUSTERED INDEX IX_InspectionItems_Code ON dbo.InspectionItems(Code);
GO

-- ============================================================================
-- TABLE 5: InspectionPhotos (出车水印照片与缺陷证明表)
-- Foreign Key: InspectionId -> Inspections (级联删除)
-- ============================================================================
CREATE TABLE dbo.InspectionPhotos (
    PhotoId INT IDENTITY(1,1) NOT NULL,
    InspectionId NVARCHAR(50) NOT NULL,
    SlotIndex INT NULL,                           -- 卡槽索引 0 ~ 5
    SlotName NVARCHAR(100) NULL,                  -- 'Cabin/Odometer', 'Front View', etc.
    PhotoUrl NVARCHAR(MAX) NOT NULL,
    IsDefect BIT NOT NULL DEFAULT 0,
    Caption NVARCHAR(255) NULL,
    GpsLat DECIMAL(10, 7) NULL,
    GpsLng DECIMAL(10, 7) NULL,
    GpsAddress NVARCHAR(500) NULL,
    [Timestamp] DATETIME2 NULL,
    CreatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_InspectionPhotos PRIMARY KEY CLUSTERED (PhotoId),
    CONSTRAINT FK_InspectionPhotos_Inspections FOREIGN KEY (InspectionId) 
        REFERENCES dbo.Inspections (InspectionId) ON DELETE CASCADE
);
GO

CREATE NONCLUSTERED INDEX IX_InspectionPhotos_InspectionId ON dbo.InspectionPhotos(InspectionId);
GO

-- ============================================================================
-- TABLE 6: AuditLogs (系统操作与调度审核安全审计日志)
-- Primary Key: LogId (e.g. 'LOG-MTTSRZIF-488')
-- ============================================================================
CREATE TABLE dbo.AuditLogs (
    LogId NVARCHAR(50) NOT NULL,
    [Timestamp] DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    EventType NVARCHAR(100) NOT NULL,             -- 'ADMIN_LOGIN', 'INSPECTION_SUBMIT', etc.
    Operator NVARCHAR(150) NOT NULL,
    IpAddress NVARCHAR(50) NULL,
    Details NVARCHAR(MAX) NULL,
    Severity NVARCHAR(20) NOT NULL DEFAULT 'info',-- 'info' | 'warning' | 'danger' | 'success'
    CreatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_AuditLogs PRIMARY KEY CLUSTERED (LogId)
);
GO

CREATE NONCLUSTERED INDEX IX_AuditLogs_Timestamp ON dbo.AuditLogs([Timestamp] DESC);
CREATE NONCLUSTERED INDEX IX_AuditLogs_EventType ON dbo.AuditLogs(EventType);
GO

-- ============================================================================
-- TABLE 7: SystemSettings (系统与调度全局配置表)
-- ============================================================================
CREATE TABLE dbo.SystemSettings (
    SettingKey NVARCHAR(100) NOT NULL,
    SettingValue NVARCHAR(MAX) NULL,
    UpdatedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_SystemSettings PRIMARY KEY CLUSTERED (SettingKey)
);
GO

-- ============================================================================
-- 3. START VALUES
-- 车辆和司机的名单是空的：请在系统的 Bulk Upload & Auto-QR 页面导入
-- ============================================================================

PRINT 'Seeding SystemSettings...';
IF NOT EXISTS (SELECT 1 FROM dbo.SystemSettings WHERE SettingKey = 'PublicBaseUrl')
BEGIN
    INSERT INTO dbo.SystemSettings (SettingKey, SettingValue) VALUES ('PublicBaseUrl', 'http://192.168.1.80:3000');
END
GO

-- ============================================================================
-- 4. VERIFICATION QUERY (执行完成后返回各表行数统计)
-- ============================================================================
PRINT '==================================================';
PRINT 'FleetInspectionDB created successfully!';
PRINT '==================================================';

SELECT 'Vehicles' AS TableName, COUNT(*) AS TotalCount FROM dbo.Vehicles
UNION ALL
SELECT 'Drivers', COUNT(*) FROM dbo.Drivers
UNION ALL
SELECT 'Inspections', COUNT(*) FROM dbo.Inspections
UNION ALL
SELECT 'InspectionItems', COUNT(*) FROM dbo.InspectionItems
UNION ALL
SELECT 'InspectionPhotos', COUNT(*) FROM dbo.InspectionPhotos
UNION ALL
SELECT 'AuditLogs', COUNT(*) FROM dbo.AuditLogs
UNION ALL
SELECT 'SystemSettings', COUNT(*) FROM dbo.SystemSettings;
GO

SET NOEXEC OFF;
GO
